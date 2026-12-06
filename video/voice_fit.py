"""Fits one clean recording per section to the video, without hard cuts.

    <venv python> video/voice_fit.py video/captures/voice      (files 1..8 in scene order)

Unlike voice_sections.py (which rebuilt a section from picked takes and joined phrases with digital silence), this
keeps the read as one continuous take: the speaker's own room sound stays under every pause, long pauses are only
shortened (the middle of the pause is removed and the two sides are crossfaded, so nothing clicks), and the lines in
CUTS are lifted out the same way. The voice is then lightly cleaned (high-pass, denoise, de-ess-ish low-pass shelf).

Writes video/voice/parts/<scene>.wav and video/voice/parts/<scene>.words.json (word times in the fitted part, for
cueing the picture), and prints each part's length.
"""
import difflib, json, re, subprocess, sys
from pathlib import Path
import numpy as np

HERE = Path(__file__).resolve().parent
FF = r"C:/Users/msaje/AppData/Local/Microsoft/WinGet/Packages/Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe/ffmpeg-8.1.2-full_build/bin/ffmpeg.exe"
IDS = ["problem", "title", "why", "how", "ens", "uniswap", "demo", "close"]
SR = 48000
# Lines lifted out of a read (to keep the film under ETHGlobal's 4-minute limit), matched loosely against the words.
#   each one is either said again elsewhere or shown on screen at that moment
CUTS = {
    "how": ["the result is written back to the ens"],                       # ENS scene: "the protocol writes the score..."
    "ens": ["agents also publish their contacts registry link consented accounts and payment preferences"],  # records panel
    "uniswap": ["measured on same blocks total so splitting doesn't help"],  # "same-block total" label on screen
    "demo": ["the live market on ethereum sepolia"],                        # "Live · Sepolia" in the browser frame
    "close": ["thank you"],
}
# Longest pause kept after a full stop / a comma / between words; longer pauses keep 5% of the excess.
CAP = {".": 0.44, ",": 0.30, "": 0.22}
KEEP_EXCESS = 0.05
XF = 0.04  # crossfade at every join (seconds)

def norm(t):
    return re.sub(r"[^a-z0-9' ]+", " ", t.lower()).split()

def decode(path, sr):
    raw = subprocess.run([FF, "-v", "error", "-i", str(path), "-f", "f32le", "-ac", "1", "-ar", str(sr), "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32).copy()

def transcribe(model, audio16):
    segs, _ = model.transcribe(audio16, word_timestamps=True, beam_size=5,
                               initial_prompt="Oathbook, ENS, Uniswap v4, Sepolia, Chainlink, Groq, MetaMask, LP, oath plan, markout.")
    return [{"w": w.word.strip(), "s": w.start, "e": w.end} for s in segs for w in s.words]

def envelope_db(x, hop):
    n = len(x) // hop
    fr = x[: n * hop].reshape(n, hop)
    return 20 * np.log10(np.sqrt((fr ** 2).mean(1)) + 1e-9)

def repair_bursts(x):
    """The phone's noise gate mutes the room to digital zero between phrases; when it reopens, the codec sometimes emits
    a ~0.1 s full-scale burst (a loud pop/buzz). A burst starts straight out of digital silence already near full
    scale (real speech ramps up). An isolated burst (room tone after it) is muted; one that runs into a word is turned
    down to that word's level, so the word stays. Returns the repaired signal and the burst times."""
    fr = int(0.002 * SR)
    n = len(x) // fr
    db = 20 * np.log10(np.sqrt((x[: n * fr].reshape(n, fr) ** 2).mean(1)) + 1e-9)
    y, found, i = x.copy(), [], 6
    while i < n - 10:
        if db[i - 5:i].max() < -85 and db[i:i + 10].max() > -9:
            k = i + int(np.argmax(db[i:i + 10] > -9))  # where it hits full scale
            j = k + 1
            while j < min(n, k + 90) and not (db[j] < -40 or (j > k + 15 and db[j] < db[k:j].max() - 14)): j += 1
            after = db[j:j + 50]
            a, b = i * fr, j * fr
            ramp = int(0.004 * SR)
            if len(after) == 0 or np.median(after) < -38:
                g, kind = 0.0, "muted"
            else:
                target = 10 ** (np.median(after[after > -40]) / 20)
                g, kind = min(1.0, target / (np.sqrt((x[a:b] ** 2).mean()) + 1e-9)), "turned down"
            y[a:b] *= g
            r = min(ramp, len(y) - b)
            y[b:b + r] *= np.linspace(g, 1, r, dtype=np.float32)  # no step where the gain lets go
            found.append((round(a / SR, 2), round((b - a) / SR, 3), kind))
            i = j
        i += 1
    return y, found

def splice(x, keeps):
    """Concatenates the kept [a, b) sample ranges with equal-power crossfades of XF seconds."""
    xf = int(XF * SR)
    out = x[keeps[0][0]:keeps[0][1]].copy()
    for a, b in keeps[1:]:
        seg = x[a:b]
        n = min(xf, len(out), len(seg))
        if n > 0:
            t = np.linspace(0, np.pi / 2, n, dtype=np.float32)
            out[-n:] = out[-n:] * np.cos(t) + seg[:n] * np.sin(t)
            out = np.concatenate([out, seg[n:]])
        else:
            out = np.concatenate([out, seg])
    return out

def mapper(keeps):
    """Original sample index -> index in the spliced output (crossfades shorten each join by XF)."""
    xf = int(XF * SR)
    starts, acc = [], 0
    for k, (a, b) in enumerate(keeps):
        starts.append(acc - (xf if k else 0))
        acc = starts[-1] + (b - a)
    def f(i):
        for k, (a, b) in enumerate(keeps):
            if i < b: return starts[k] + max(0, i - a)
        return acc
    return f

def main(folder):
    from faster_whisper import WhisperModel
    model = WhisperModel("small.en", device="cpu", compute_type="int8")
    parts = HERE / "voice" / "parts"
    parts.mkdir(parents=True, exist_ok=True)
    report = {}
    for n, sid in enumerate(IDS, start=1):
        src = next(p for p in Path(folder).iterdir() if p.stem == str(n))
        x, bursts = repair_bursts(decode(src, SR))
        if bursts: print(f"  [{sid}] repaired {len(bursts)} codec bursts: {bursts}")
        words = transcribe(model, decode(src, 16000))
        toks = [norm(w["w"]) for w in words]
        flat = [(i, t) for i, ts in enumerate(toks) for t in ts]
        # --- 1. lines to lift out: remove from the middle of the pause before to the middle of the pause after
        cut_ranges = []
        db0 = envelope_db(x, int(0.01 * SR))
        for phrase in CUTS.get(sid, []):
            target = norm(phrase)
            seq = [t for _, t in flat]
            best = max(((difflib.SequenceMatcher(None, seq[i:i + len(target)], target).ratio(), i) for i in range(len(seq) - len(target) + 1)), default=(0, 0))
            if best[0] < 0.75: print(f"  [{sid}] cut not found: {phrase}"); continue
            lo, hi = best[1], best[1] + len(target) - 1
            while lo < hi and seq[lo] not in target: lo += 1   # a neighbouring word caught in the window stays
            while hi > lo and seq[hi] not in target: hi -= 1
            wi, wj = flat[lo][0], flat[hi][0]
            # cut at the quietest 10 ms inside each neighbouring pause (whisper's word edges are loose)
            def quiet(t0, t1):
                f0, f1 = int(max(0, t0) * 100), max(int(max(0, t0) * 100) + 1, int(t1 * 100))
                return (f0 + int(np.argmin(db0[f0:f1]))) / 100 + 0.005
            a = quiet(words[wi - 1]["e"] - 0.02, max(words[wi - 1]["e"], words[wi]["s"] + 0.03)) if wi > 0 else max(0, words[wi]["s"] - 0.2)
            b = quiet(min(words[wj]["e"], words[wj + 1]["s"] - 0.03), words[wj + 1]["s"] + 0.02) if wj + 1 < len(words) else len(x) / SR
            cut_ranges.append((a, b, wi, wj))
            print(f"  [{sid}] lifted out {a:.2f}-{b:.2f}: {' '.join(w['w'] for w in words[wi:wj + 1])}")
        dropped = {k for _, _, wi, wj in cut_ranges for k in range(wi, wj + 1)}
        kw = [w for k, w in enumerate(words) if k not in dropped]
        # --- 2. pauses: silence runs from the energy envelope, classified by the punctuation of the word before
        hop = int(0.01 * SR)
        db = envelope_db(x, hop)
        floor = np.percentile(db[db > -85], 10)  # room tone (the gate's digital zero left out)
        loud = db > max(-42, floor + 8)
        rem = [(int(a * SR), int(b * SR)) for a, b, _, _ in cut_ranges]
        # where the voice really starts and stops (sustained above -32 dB for 50 ms; whisper's first and last word times
        # can be off by a second when a read opens with a breath), lifted lines left out
        speech = db > -32
        for a, b, _, _ in cut_ranges: speech[int(a * 100):int(b * 100) + 1] = False
        run = np.convolve(speech.astype(int), np.ones(5, int), "valid") == 5
        onset, offset = np.argmax(run) * 0.01, (len(run) - np.argmax(run[::-1]) + 4) * 0.01
        first = max(0.0, onset - 0.25); last = min(len(x) / SR, offset + 0.55)
        rem.insert(0, (0, int(first * SR))); rem.append((int(last * SR), len(x)))
        for k in range(1, len(kw)):
            ga, gb = kw[k - 1]["e"], kw[k]["s"]
            if gb - ga < 0.25: continue
            if any(a <= ga * SR and gb * SR <= b for a, b in rem): continue
            if any(ga * SR < b and a < gb * SR for a, b in rem[1:-1]): continue  # next to a lifted line: leave it
            # the real silence inside this word gap (energy below threshold), with margins for soft onsets and tails
            fa, fb = int(ga / 0.01), int(gb / 0.01)
            q = np.where(loud[fa:fb])[0]
            sa, sb = ga, gb
            if len(q):  # whisper's edges are loose: trust the envelope near them
                lead = q[q < (fb - fa) / 2]; trail = q[q >= (fb - fa) / 2]
                if len(lead): sa = ga + (lead.max() + 1) * 0.01
                if len(trail): sb = ga + trail.min() * 0.01
            sa += 0.09; sb -= 0.11
            L = sb - sa
            p = kw[k - 1]["w"][-1:]
            cap = CAP["." if p and p in ".?!:;" else "," if p == "," else ""] - 0.20  # the margins are kept on top
            if L <= cap: continue
            keep = cap + KEEP_EXCESS * (L - cap)
            mid = (sa + sb) / 2
            rem.append((int((mid - (L - keep) / 2) * SR), int((mid + (L - keep) / 2) * SR)))
        rem.sort()
        keeps, pos = [], 0
        for a, b in rem:
            if a > pos: keeps.append((pos, a))
            pos = max(pos, b)
        if pos < len(x): keeps.append((pos, len(x)))
        y = splice(x, keeps)
        f = mapper(keeps)
        out_words = [{"w": w["w"], "s": f(int(w["s"] * SR)) / SR, "e": f(int(w["e"] * SR)) / SR} for w in kw]
        onset_out = f(int(onset * SR)) / SR
        lead = 0.25 - onset_out  # a read that starts right on its first word gets a little air before it
        if lead > 0:
            y = np.concatenate([np.zeros(int(lead * SR), np.float32), y])
            for w in out_words: w["s"] += lead; w["e"] += lead
            onset_out += lead
        for w in out_words: w["s"], w["e"] = max(0.0, w["s"]), max(0.0, w["e"])
        fade_in, fade_out = int(max(0.005, min(0.12, onset_out - 0.03)) * SR), int(0.3 * SR)
        y[:fade_in] *= np.linspace(0, 1, fade_in, dtype=np.float32)
        y[-fade_out:] *= np.linspace(1, 0, fade_out, dtype=np.float32) ** 2
        out_words = [{"w": w["w"], "s": round(w["s"], 3), "e": round(w["e"], 3)} for w in out_words]
        out = parts / f"{sid}.wav"
        clean = "highpass=f=85,afftdn=nr=14:nf=-38:tn=1,equalizer=f=7000:t=q:w=1.2:g=-2,alimiter=limit=0.95"
        subprocess.run([FF, "-v", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", "1", "-i", "-", "-af", clean, "-c:a", "pcm_s16le", str(out)],
                       input=y.astype(np.float32).tobytes(), check=True)
        (parts / f"{sid}.words.json").write_text(json.dumps(out_words), encoding="utf8")
        report[sid] = (len(x) / SR, len(y) / SR, out_words[0]["s"], out_words[-1]["e"])
        print(f"{sid:8} raw {len(x)/SR:5.1f} s -> fitted {len(y)/SR:5.1f} s   voice starts {onset_out:.2f}   floor {floor:.0f} dB")
    print(f"total fitted {sum(v[1] for v in report.values()):.1f} s")

if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else str(HERE / "captures" / "voice"))
