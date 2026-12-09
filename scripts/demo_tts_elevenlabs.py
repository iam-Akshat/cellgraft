"""Generate natural human-sounding TTS voiceovers for CellGraft using ElevenLabs.

Loads ELEVENLABS_API_KEY from .env (never hardcoded) before initializing the SDK.
Uses ElevenLabs `eleven_v4` with the pre-made `George` voice (`JBFqnCBsd6RMkjVDRZzb`)
and request stitching (`previous_text` / `next_text`) for seamless narration.

Usage:
    # Synthesize a single clip
    uv run --extra tts python scripts/demo_tts_elevenlabs.py --text "Hello from CellGraft." --out out.mp3

    # Synthesize all 8 CellGraft demo video scenes + manifest.json
    uv run --extra tts python scripts/demo_tts_elevenlabs.py --demo-video --out-dir /path/to/audio
"""

from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path

from dotenv import load_dotenv

# Load .env from repo root into process environment before initializing ElevenLabs SDK
REPO_ROOT = Path(__file__).resolve().parent.parent
load_dotenv(REPO_ROOT / ".env")

from elevenlabs import ElevenLabs, VoiceSettings  # noqa: E402

DEFAULT_VOICE_ID = "JBFqnCBsd6RMkjVDRZzb"  # George (pre-made, warm narrative male)
DEFAULT_MODEL_ID = "eleven_v4"
DEFAULT_OUTPUT_FORMAT = "mp3_44100_128"

DEMO_SCENES = [
    {
        "id": "01_hook",
        "tts_text": (
            "DeepMind's Cell Gemma predicts how a human cell reacts when you switch off a gene. "
            "But on its own, it's a black box. Is it reading biology, or just memorizing names?"
        ),
        "caption_text": (
            "DeepMind's CellGemma predicts how a human cell reacts when you switch off a gene. "
            "But on its own, it's a black box—is it reading biology, or just memorizing names?"
        ),
        "pad_before": 0.25,
        "pad_after": 0.30,
    },
    {
        "id": "02_blindfold",
        "tts_text": (
            "Meet Cell Graft. We blindfolded 59 essential genes behind Oh R one A one, "
            "a silent nose receptor in blood cells, leaving only each gene's protein graph."
        ),
        "caption_text": (
            "Meet CellGraft. We blindfolded 59 essential genes behind OR1A1—"
            "a silent nose receptor in blood cells—leaving only each gene's protein graph."
        ),
        "pad_before": 0.18,
        "pad_after": 0.28,
    },
    {
        "id": "03_proof",
        "tts_text": (
            "Even blindfolded, Cell Gemma closely matched real Rep-lo-gull lab screens, "
            "while cutting the links collapsed accuracy. "
            "In sparse neighborhoods, it beat neighbor averaging 12 out of 17 times."
        ),
        "caption_text": (
            "Even blindfolded, CellGemma closely matched real Replogle lab screens, "
            "while cutting the links collapsed accuracy. "
            "In sparse neighborhoods, it beat neighbor averaging 12 out of 17 times."
        ),
        "pad_before": 0.18,
        "pad_after": 0.30,
    },
    {
        "id": "04_transplant",
        "tts_text": (
            "Next, a duel: keep Gene A's real name, transplant Gene B's neighborhood. "
            "Across 30 cross-pathway swaps, the grafted graph overrode the gene's name every time. "
            "The graph steers the cell."
        ),
        "caption_text": (
            "Next, a duel: keep Gene A's real name, transplant Gene B's neighborhood. "
            "Across 30 cross-pathway swaps, the grafted graph overrode the gene's name every time. "
            "The graph steers the cell."
        ),
        "pad_before": 0.18,
        "pad_after": 0.30,
    },
    {
        "id": "05_plottwist",
        "tts_text": (
            "Then a surprise inside H S P A five. "
            "Keeping all its links traps the cell in generic stress. "
            "Snip just three red sensor edges, and it flips to true repair, seven out of seven."
        ),
        "caption_text": (
            "Then a surprise inside HSPA5. "
            "Keeping all its links traps the cell in generic stress. "
            "Snip just three red sensor edges—and it flips to true repair, 7 out of 7."
        ),
        "pad_before": 0.18,
        "pad_after": 0.32,
    },
    {
        "id": "06_relate_arch",
        "tts_text": (
            "Cell Gemma alone only outputs a flat gene list, never why. "
            "Relate unites the protein web, every virtual surgery, and real lab outcomes in one browser graph. "
            "A short multi-hop query traces how one edited edge cascades to mimic a real knockdown, "
            "73 times faster than Python."
        ),
        "caption_text": (
            "CellGemma alone only outputs a flat gene list—never why. "
            "Relate unites the protein web, every virtual surgery, and real lab outcomes in one browser graph. "
            "A short multi-hop query traces how one edited edge cascades to mimic a real knockdown—"
            "73× faster than Python."
        ),
        "pad_before": 0.18,
        "pad_after": 0.30,
    },
    {
        "id": "07_live_sim",
        "tts_text": (
            "That powers our live drug-surgery simulator across nearly 20,000 genes. "
            "Instead of black-box text prompts, click any protein edge to cut it. "
            "Each live prediction writes back into Relate, scoring hallucination, "
            "ranking wet-lab matches, and tracing the exact pathway behind the shift."
        ),
        "caption_text": (
            "That powers our live drug-surgery simulator across nearly 20,000 genes. "
            "Instead of black-box text prompts, click any protein edge to cut it. "
            "Each live prediction writes back into Relate—scoring hallucination, "
            "ranking wet-lab matches, and tracing the exact pathway behind the shift."
        ),
        "pad_before": 0.18,
        "pad_after": 0.32,
    },
    {
        "id": "08_outro",
        "tts_text": (
            "Clone the repo to explore the entire graph right in your browser. "
            "Cell Graft: test the graph instead of trusting it."
        ),
        "caption_text": (
            "Clone the repo to explore the entire graph right in your browser. "
            "CellGraft: test the graph instead of trusting it."
        ),
        "pad_before": 0.18,
        "pad_after": 1.10,
    },
]


def create_client() -> ElevenLabs:
    """Create an ElevenLabs client using ELEVENLABS_API_KEY from the environment."""
    return ElevenLabs()


def probe_duration(path: Path) -> float:
    out = subprocess.check_output(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(path),
        ],
        text=True,
    ).strip()
    return float(out)


def synthesize_speech(
    text: str,
    output_path: Path,
    *,
    client: ElevenLabs | None = None,
    voice_id: str = DEFAULT_VOICE_ID,
    model_id: str = DEFAULT_MODEL_ID,
    output_format: str = DEFAULT_OUTPUT_FORMAT,
    stability: float = 0.55,
    similarity_boost: float = 0.75,
    previous_text: str | None = None,
    next_text: str | None = None,
) -> Path:
    """Synthesize speech to an audio file via ElevenLabs eleven_v4."""
    client = client or create_client()
    kwargs: dict = {
        "text": text,
        "voice_id": voice_id,
        "model_id": model_id,
        "output_format": output_format,
        "voice_settings": VoiceSettings(
            stability=stability,
            similarity_boost=similarity_boost,
        ),
    }
    if previous_text:
        kwargs["previous_text"] = previous_text
    if next_text:
        kwargs["next_text"] = next_text

    audio = client.text_to_speech.convert(**kwargs)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with open(output_path, "wb") as f:
        for chunk in audio:
            f.write(chunk)
    return output_path


def synthesize_demo_scenes(
    out_dir: Path,
    *,
    voice_id: str = DEFAULT_VOICE_ID,
    model_id: str = DEFAULT_MODEL_ID,
    only: set[str] | None = None,
) -> Path:
    """Generate all 8 CellGraft demo voiceover scenes with request stitching."""
    out_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = out_dir / "manifest.json"
    existing = {}
    if only and manifest_path.exists():
        existing = {x["id"]: x for x in json.loads(manifest_path.read_text())["scenes"]}

    client = create_client()
    manifest = []
    total = 0.0

    for idx, scene in enumerate(DEMO_SCENES):
        sid = scene["id"]
        if only and sid not in only and sid in existing:
            entry = existing[sid]
            manifest.append(entry)
            total += entry["duration"]
            continue

        raw_mp3 = out_dir / f"{sid}_raw.mp3"
        padded_wav = out_dir / f"{sid}.wav"
        sub_file = out_dir / f"{sid}.json"

        prev_text = DEMO_SCENES[idx - 1]["tts_text"] if idx > 0 else None
        next_text = DEMO_SCENES[idx + 1]["tts_text"] if idx + 1 < len(DEMO_SCENES) else None

        synthesize_speech(
            scene["tts_text"],
            raw_mp3,
            client=client,
            voice_id=voice_id,
            model_id=model_id,
            previous_text=prev_text,
            next_text=next_text,
        )
        raw_dur = probe_duration(raw_mp3)
        pad_b = scene["pad_before"]
        pad_a = scene["pad_after"]
        af = (
            "silenceremove=start_periods=1:start_duration=0.02:start_threshold=-42dB,"
            "areverse,silenceremove=start_periods=1:start_duration=0.02:start_threshold=-42dB,areverse,"
            f"adelay={int(pad_b * 1000)}|{int(pad_b * 1000)},apad=pad_dur={pad_a},aresample=48000"
        )
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-i",
                str(raw_mp3),
                "-af",
                af,
                "-ac",
                "2",
                "-ar",
                "48000",
                str(padded_wav),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        dur = probe_duration(padded_wav)
        sub_file.write_text("[]")
        entry = {
            **scene,
            "text": scene["caption_text"],
            "raw_duration": round(raw_dur, 3),
            "duration": round(dur, 3),
            "wav": str(padded_wav),
            "timings": str(sub_file),
            "provider": "elevenlabs",
            "voice_id": voice_id,
            "model_id": model_id,
        }
        manifest.append(entry)
        total += dur
        print(f"{sid:16s}  raw={raw_dur:5.2f}s  padded={dur:5.2f}s", flush=True)

    manifest_path.write_text(
        json.dumps({"total_duration": round(total, 3), "scenes": manifest}, indent=2)
    )
    print(f"TOTAL AUDIO DURATION: {total:.2f}s -> {manifest_path}", flush=True)
    return manifest_path


def main() -> None:
    parser = argparse.ArgumentParser(description="ElevenLabs TTS helper for CellGraft.")
    parser.add_argument("--text", help="Single text string to synthesize.")
    parser.add_argument("--out", type=Path, default=Path("output.mp3"), help="Output MP3 path for --text.")
    parser.add_argument("--demo-video", action="store_true", help="Synthesize all 8 CellGraft demo video scenes.")
    parser.add_argument("--out-dir", type=Path, help="Output audio directory for --demo-video.")
    parser.add_argument("--scenes", nargs="*", help="Optional subset of scene IDs for --demo-video.")
    parser.add_argument("--voice-id", default=DEFAULT_VOICE_ID, help="ElevenLabs voice ID (default: George).")
    parser.add_argument("--model-id", default=DEFAULT_MODEL_ID, help="ElevenLabs model ID (default: eleven_v4).")
    args = parser.parse_args()

    if args.demo_video:
        if not args.out_dir:
            parser.error("--out-dir is required with --demo-video")
        synthesize_demo_scenes(
            args.out_dir,
            voice_id=args.voice_id,
            model_id=args.model_id,
            only=set(args.scenes) if args.scenes else None,
        )
    elif args.text:
        out = synthesize_speech(
            args.text,
            args.out,
            voice_id=args.voice_id,
            model_id=args.model_id,
        )
        print(f"Wrote {out}")
    else:
        parser.print_help()


if __name__ == "__main__":
    main()
