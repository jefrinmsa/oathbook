"""Cleans one recording per section into the narration parts mix.mjs needs.

    <venv python> video/voice_sections.py video/voice/v2

Each file <scene>.ogg (or .mp3/.m4a/.wav) holds one section's read. It is transcribed locally with word start and end
times; a spoken "Section N" label is dropped; for every script sentence the last good take is kept (so a fumbled
first attempt drops out); pauses longer than 0.55 s become 0.3 s; each phrase is trimmed to the voice and faded; and the
result is lightly cleaned (high-pass, gentle denoise). Writes video/voice/parts/<scene>.wav and prints each length.
"""
import difflib, json, re, subprocess, sys
from pathlib import Path
import numpy as np

HERE = Path(__file__).resolve().parent
FF = r"C:/Users/msaje/AppData/Local/Microsoft/WinGet/Packages/Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe/ffmpeg-8.1.2-full_build/bin/ffmpeg.exe"
FFP = FF.replace("ffmpeg.exe", "ffprobe.exe")
SCRIPT = {s["id"]: s["text"] for s in json.loads((HERE / "voiceover.json").read_text(encoding="utf8"))["scenes"]}
NUMWORDS = {"one", "two", "three", "four", "five", "six", "seven", "eight", "won", "to", "too", "for", "ate", "1", "2", "3", "4", "5", "6", "7", "8"}
# Extra silence after a sentence (scene -> {sentence index: seconds}), where the picture needs a beat: the MetaMask
# stills after "...post the bond."
BEATS = {"demo": {2: 3.0}}
SUBS = {"138": "one hundred thirty eight", "108": "one hundred eight", "v4": "v four", "15": "fifteen", "30": "thirty", "60": "sixty", "100": "hundred"}

def norm(text):
    text = text.lower().replace("’", "'")
    out = []
    for w in re.sub(r"[^a-z0-9' ]+", " ", text).split():
        out.extend(SUBS.get(w, w).split())
    return out

def sentences(text):
    return [s.strip() for s in re.split(r"(?<=[.!?])\s+", text) if s.strip()]

def main(folder):
    from faster_whisper import WhisperModel
    model = WhisperModel("small.en", device="cpu", compute_type="int8")
    parts = HERE / "voice" / "parts"
    parts.mkdir(parents=True, exist_ok=True)
    for sid, text in SCRIPT.items():
        src = next((p for p in Path(folder).glob(f"{sid}.*") if p.suffix.lower() in (".ogg", ".mp3", ".m4a", ".wav")), None)
        if not src: print(f"{sid}: missing"); continue
        raw = subprocess.run([FF, "-v", "error", "-i", str(src), "-f", "s16le", "-ac", "1", "-ar", "16000", "-"], capture_output=True, check=True).stdout
        segs, _ = model.transcribe(np.frombuffer(raw, np.int16).astype(np.float32) / 32768, word_timestamps=True, beam_size=5,
                                   initial_prompt="Oathbook, ENS, Uniswap v4, Sepolia, Chainlink, Groq, MetaMask, LP, oath plan, markout.")
        words = []
        for s in segs:
            for w in s.words or []:
                toks = norm(w.word)
                for t in toks: words.append({"w": t, "s": w.start, "e": w.end})
        toks = [w["w"] for w in words]
        # drop a spoken "Section N" label
        start = 0
        for i in range(min(len(toks) - 1, 6)):
            if toks[i] in ("section", "sections") and toks[i + 1] in NUMWORDS: start = i + 2
        kept, cursor = [], start
        sents = sentences(text)
        def cands(target, frm):
            L, out = len(target), []
            thr = 0.7 if L >= 7 else 0.6
            for i in range(frm, len(toks)):
                best = None
                for size in range(max(1, L - 3), L + 3):
                    if i + size > len(toks): break
                    r = difflib.SequenceMatcher(None, toks[i:i + size], target).ratio()
                    if best is None or r > best[2] + 1e-9 or (abs(r - best[2]) < 1e-9 and size < best[1]): best = (i, size, r)
                if best and best[2] >= thr: out.append(best)
            return [c for c in out if not any(o[0] in (c[0] - 1, c[0] + 1) and o[2] > c[2] for o in out)]
        for j, sent in enumerate(sents):
            target = norm(sent)
            cs = cands(target, cursor)
            if not cs:
                # never drop speech: an unmatched last sentence keeps everything said after the previous one
                if j == len(sents) - 1 and cursor < len(words):
                    kept.append((cursor, len(words) - 1)); print(f"  [{sid}] last sentence kept as read: {' '.join(toks[cursor:])[:60]}")
                else:
                    print(f"  [{sid}] not found: {sent[:50]}")
                continue
            first = cs[0]
            nxt = None
            if j + 1 < len(sents):
                ncs = cands(norm(sents[j + 1]), first[0] + first[1])
                nxt = ncs[0][0] if ncs else None
            pool = [c for c in cs if nxt is None or c[0] < nxt]
            strong = [c for c in pool if c[2] >= max(0.8, first[2] - 0.05)]
            i, size, r = strong[-1] if strong else max(pool, key=lambda c: c[2])
            kept.append((i, i + size - 1))
            cursor = i + size
        if not kept:
            print(f"{sid}: nothing matched; using the whole read"); kept = [(start, len(words) - 1)]
        if kept[0][0] > start:  # words before the first matched sentence are the opening of the read, not a fumble
            kept[0] = (start, kept[0][1])
        # one or two words between consecutive sentences (a leading "In", "And", "The") belong to the next sentence;
        # longer stretches are fumbles and stay out
        for k in range(1, len(kept)):
            if 0 < kept[k][0] - kept[k - 1][1] - 1 <= 2:
                kept[k] = (kept[k - 1][1] + 1, kept[k][1])
        # phrases: split the kept spans at pauses longer than 0.55 s
        phrases, after = [], []  # after[k]: silence after phrase k
        for si, (a, b) in enumerate(kept):
            cur = [words[a]["s"], words[a]["e"]]
            for k in range(a + 1, b + 1):
                if words[k]["s"] - words[k - 1]["e"] > 0.55: phrases.append(cur); after.append(0.22); cur = [words[k]["s"], words[k]["e"]]
                else: cur[1] = words[k]["e"]
            phrases.append(cur); after.append(BEATS.get(sid, {}).get(si, 0.22))
        trim = "silenceremove=start_periods=1:start_threshold=-46dB:start_silence=0.12"  # used on the reversed tail only
        chain, order = [], ""
        for k, (s, e) in enumerate(phrases):
            chain.append(f"[0:a]atrim={max(0, s - 0.26):.3f}:{e + 0.3:.3f},asetpts=PTS-STARTPTS,areverse,{trim},areverse,"
                         f"afade=t=in:d=0.02,areverse,afade=t=in:d=0.05,areverse[p{k}]")
            order += f"[p{k}]"
            if k < len(phrases) - 1:
                chain.append(f"anullsrc=r=48000:cl=mono,atrim=0:{after[k]}[g{k}]"); order += f"[g{k}]"
        out = parts / f"{sid}.wav"
        flt = ";".join(chain) + f";{order}concat=n={2 * len(phrases) - 1}:v=0:a=1,highpass=f=80,afftdn=nf=-28,apad=pad_dur=0.2[out]"
        subprocess.run([FF, "-v", "error", "-y", "-i", str(src), "-filter_complex", flt, "-map", "[out]", "-ar", "48000", "-ac", "1", str(out)], check=True)
        dur = float(subprocess.run([FFP, "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(out)], capture_output=True, text=True).stdout)
        heard = " ".join(toks[start:])
        print(f"{sid:8} {dur:5.1f} s  {len(kept)}/{len(sents)} sentences  {len(phrases)} phrases  | {heard[:110]}")

if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else str(HERE / "voice" / "v2"))
