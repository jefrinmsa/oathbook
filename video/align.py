"""Cuts one voice-over recording into the video's eight sections.

    <venv python> video/align.py [path/to/recording]      (default: the only audio file in video/voice/)

The reader says "Section one" ... "Section eight" before each part and may retake any sentence. The recording is
transcribed locally (faster-whisper, word timestamps); each script sentence is matched inside its section and the LAST
good take is kept, so fumbles and "again" are dropped. Kept sentences are joined with short natural pauses, faded
at every cut, lightly cleaned (high-pass, gentle denoise) and written to video/voice/parts/<scene>.wav for mix.mjs.
"""
import difflib, json, re, subprocess, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
FF = r"C:/Users/msaje/AppData/Local/Microsoft/WinGet/Packages/Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe/ffmpeg-8.1.2-full_build/bin/ffmpeg.exe"
SCENES = json.loads((HERE / "voiceover.json").read_text(encoding="utf8"))["scenes"]
TARGET = {"problem": 13.6, "title": 10.6, "why": 17.2, "how": 31.5, "ens": 41.2, "uniswap": 41.8, "demo": 47.5, "close": 11.0}
NUM = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8,
       "1": 1, "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 7, "8": 8,
       "won": 1, "to": 2, "too": 2, "tree": 3, "for": 4, "fore": 4, "sex": 6, "ate": 8}
WORDNUM = {"138": "one hundred thirty eight", "108": "one hundred eight", "v4": "v four"}

def norm(text):
    text = text.lower().replace("’", "'")
    for k, v in WORDNUM.items(): text = text.replace(k, v)
    return [w for w in re.sub(r"[^a-z0-9' ]+", " ", text).split() if w]

def sentences(text):
    return [s.strip() for s in re.split(r"(?<=[.!?])\s+", text) if s.strip()]

def find_audio():
    if len(sys.argv) > 1: return Path(sys.argv[1])
    files = [p for p in (HERE / "voice").iterdir() if p.suffix.lower() in (".mp3", ".m4a", ".wav", ".aac", ".ogg", ".flac", ".webm")]
    if len(files) != 1: sys.exit(f"put exactly one recording in {HERE / 'voice'} (found {len(files)})")
    return files[0]

def main():
    audio = find_audio()
    wav = HERE / "voice" / "parts" / "_full.wav"
    wav.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run([FF, "-v", "error", "-y", "-i", str(audio), "-ac", "1", "-ar", "48000", str(wav)], check=True)
    from faster_whisper import WhisperModel
    import numpy as np
    # Decode with ffmpeg (16 kHz mono float) and hand the samples to the model: no PyAV involved.
    raw = subprocess.run([FF, "-v", "error", "-i", str(wav), "-f", "s16le", "-ac", "1", "-ar", "16000", "-"], capture_output=True, check=True).stdout
    samples = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    model = WhisperModel("small.en", device="cpu", compute_type="int8")
    segs, _ = model.transcribe(samples, word_timestamps=True, vad_filter=False, beam_size=5,
                               initial_prompt="Oathbook, ENS, Uniswap v4, Sepolia, Chainlink, Groq, MetaMask, LP, oath plan, markout.")
    words = []
    for s in segs:
        for w in s.words or []:
            for t in norm(w.word): words.append({"w": t, "s": w.start, "e": w.end})
    print(f"transcribed {len(words)} words from {audio.name}")
    (HERE / "voice" / "parts" / "_transcript.txt").write_text(chr(10).join(f"{w['s']:8.2f} {w['w']}" for w in words), encoding="utf8")
    toks = [w["w"] for w in words]
    # section markers: "section" followed by a number word
    marks = {}
    for i in range(len(toks) - 1):
        if toks[i] in ("section", "sections") and toks[i + 1] in NUM: marks[NUM[toks[i + 1]]] = i
    print("section markers found:", sorted(marks))
    report = []
    for n, scene in enumerate(SCENES, start=1):
        lo = marks.get(n, None)
        hi = min([v for k, v in marks.items() if k > n] or [len(toks)])
        if lo is None:  # no marker: search after the previous section's marker
            lo = max([v for k, v in marks.items() if k < n] or [0])
        else:
            lo += 2
        kept, cursor = [], lo
        sents = sentences(scene["text"])
        def cands(target, frm, thr):
            L, out = len(target), []
            for i in range(frm, hi):
                best = None
                for size in range(max(1, L - 3), L + 3):
                    if i + size > hi: break
                    r = difflib.SequenceMatcher(None, toks[i:i + size], target).ratio()
                    if best is None or r > best[2] + 1e-9 or (abs(r - best[2]) < 1e-9 and size < best[1]): best = (i, size, r)
                if best and best[2] >= thr: out.append(best)
            # keep local maxima only (a take, not every shifted window of it)
            peaks = [c for k, c in enumerate(out) if not any(o[0] in (c[0] - 1, c[0] + 1) and o[2] > c[2] for o in out)]
            return peaks
        for j, sent in enumerate(sents):
            target = norm(sent)
            thr = 0.72 if len(target) >= 7 else 0.66
            cs = cands(target, cursor, thr)
            if not cs:
                print(f"  [section {n}] not found: {sent[:60]}...")
                continue
            first = cs[0]
            # the next sentence's first take bounds where a retake of this one can be
            nxt = None
            if j + 1 < len(sents):
                ncs = cands(norm(sents[j + 1]), first[0] + first[1], 0.72 if len(norm(sents[j + 1])) >= 7 else 0.66)
                nxt = ncs[0][0] if ncs else None
            pool = [c for c in cs if nxt is None or c[0] < nxt]
            # a retake must be a near-complete read: prefer the last strong take, else the best
            strong = [c for c in pool if c[2] >= max(0.82, first[2] - 0.05)]
            i, size, r = (strong[-1] if strong else max(pool, key=lambda c: c[2]))
            tset = set(target)
            while size > 1 and toks[i] not in tset: i, size = i + 1, size - 1
            while size > 1 and toks[i + size - 1] not in tset: size -= 1
            kept.append((words[i]["s"], words[i + size - 1]["e"], r))
            print(f"  [section {n}] kept r={r:.2f} {words[i]['s']:7.2f}-{words[i + size - 1]['e']:7.2f}: {' '.join(toks[i:i + size])[:70]}")
            cursor = i + size
        if not kept:
            report.append((scene["id"], 0, TARGET[scene["id"]], "MISSING")); continue
        parts = []
        for k, (s, e, r) in enumerate(kept):
            s = max(0, s - 0.06); e = e + 0.18
            parts.append(f"[0:a]atrim={s:.3f}:{e:.3f},asetpts=PTS-STARTPTS,afade=t=in:d=0.02,afade=t=out:st={max(0, e - s - 0.06):.3f}:d=0.06[p{k}]")
        gap = "anullsrc=r=48000:cl=mono,atrim=0:0.28[g]"
        chain = ";".join(parts) + ";" + ";".join(f"{gap.replace('[g]', f'[g{k}]')}" for k in range(len(kept) - 1))
        order = "".join(f"[p{k}]" + (f"[g{k}]" if k < len(kept) - 1 else "") for k in range(len(kept)))
        n_in = 2 * len(kept) - 1
        out = HERE / "voice" / "parts" / f"{scene['id']}.wav"
        flt = f"{chain};{order}concat=n={n_in}:v=0:a=1,highpass=f=80,afftdn=nf=-28,apad=pad_dur=0.25[out]"
        subprocess.run([FF, "-v", "error", "-y", "-i", str(wav), "-filter_complex", flt, "-map", "[out]", "-ar", "48000", str(out)], check=True)
        dur = float(subprocess.run([FF.replace("ffmpeg.exe", "ffprobe.exe"), "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(out)],
                                   capture_output=True, text=True).stdout or 0)
        limit = TARGET[scene["id"]] + 0.6
        if dur > limit:  # a little faster, never more than 8%, only when the section would overrun its scene
            tempo = min(1.08, dur / limit)
            tmp = out.with_name(out.stem + "_t.wav")
            subprocess.run([FF, "-v", "error", "-y", "-i", str(out), "-af", f"atempo={tempo:.4f}", str(tmp)], check=True)
            tmp.replace(out)
            dur = dur / tempo
        status = "ok" if dur <= limit else "LONG (re-read this section a bit faster)"
        report.append((scene["id"], dur, TARGET[scene["id"]], status))
    print("\nsection   length  target  status")
    for sid, d, t, st in report: print(f"{sid:<9} {d:6.1f}  {t:6.1f}  {st}")

if __name__ == "__main__":
    main()
