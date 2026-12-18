#!/usr/bin/env python3
"""
SamuderaKepri AI Live 24/7 - Automated Broadcast Generator (100% Free Tier)
Fetches the 8 latest posts from samuderakepri.co.id WordPress REST API,
reads voice mode (Gadis, Ardi, or alternating Duo) from Firestore settings/ailive,
cleans newspaper datelines/HTML/URLs, rewrites into natural TV anchor scripts
via Gemini Free Tier (with clean spoken fallback), synthesizes Indonesian
TV anchor audio with edge-tts (+4% rate), removes stale MP3s, and writes
public/broadcast/playlist.json.
"""

import asyncio
import html
import json
import os
import re
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import edge_tts
import requests
from bs4 import BeautifulSoup

WP_API_URL = "https://www.samuderakepri.co.id/wp-json/wp/v2/posts?_embed&per_page=8"
ROOT_DIR = Path(__file__).resolve().parent.parent
OUTPUT_DIR = ROOT_DIR / "public" / "broadcast"
PLAYLIST_PATH = OUTPUT_DIR / "playlist.json"
FIREBASE_CONFIG_PATH = ROOT_DIR / "firebase-applet-config.json"

VALID_VOICES = ("id-ID-GadisNeural", "id-ID-RonnyPaslan", "duo")
VOICE_LABELS = {
    "id-ID-GadisNeural": "Gadis",
    "id-ID-RonnyPaslan": "Ronny Paslan",
}

SEGMENT_OPENERS = [
    "Selamat mengikuti siaran SamuderaKepri TV. Kabar pertama datang dari kanal {category}.",
    "Beralih ke informasi selanjutnya dari {category}.",
    "Sementara itu pemirsa, informasi dari kanal {category}.",
    "Kabar berikutnya datang dari kanal {category}.",
    "Pemirsa, kita simak perkembangan terbaru di kanal {category}.",
    "Informasi lain yang kami himpun dari kanal {category}.",
    "Masih bersama SamuderaKepri TV, berikutnya dari kanal {category}.",
    "Sebagai penutup segmen berita kali ini, dari kanal {category}.",
]

SEGMENT_CLOSERS = [
    "Demikian laporan terkini dari redaksi.",
    "Kita nantikan perkembangan informasi selanjutnya.",
    "Tetap bersama SamuderaKepri TV.",
    "Simak laporan lengkapnya di portal SamuderaKepri.",
    "Sekian rangkuman informasi dari tim liputan kami.",
    "Kami terus memantau perkembangannya untuk Anda.",
    "Demikian kabar daerah kali ini.",
    "Terima kasih telah menyimak siaran berita SamuderaKepri TV.",
]


def clean_html_text(raw_html: str) -> str:
    if not raw_html:
        return ""
    soup = BeautifulSoup(raw_html, "html.parser")
    for tag in soup(["script", "style", "noscript"]):
        tag.decompose()
    text = soup.get_text(separator=" ", strip=True)
    text = html.unescape(text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def clean_article_for_speech(raw_text: str) -> str:
    if not raw_text:
        return ""
    text = html.unescape(raw_text)

    # Remove URLs and domain fragments
    text = re.sub(r"https?://\S+", "", text, flags=re.IGNORECASE)
    text = re.sub(r"\bwww\.\S+", "", text, flags=re.IGNORECASE)

    # Remove rigid newspaper datelines such as "BATAM, SAMUDERAKEPRI.CO.ID —"
    text = re.sub(
        r"^[A-ZÀ-ÿ0-9\.\-\s]{2,45},\s*(?:WWW\.)?SAMUDERAKEPRI\.CO\.ID\s*[—–\-:]+\s*",
        "",
        text,
        flags=re.IGNORECASE,
    )
    text = re.sub(
        r"^[A-ZÀ-ÿ\s]{2,30},\s*[A-Z0-9\.\-]{3,35}\s*[—–\-]+\s*",
        "",
        text,
    )

    # Remove editorial boilerplate tags
    text = re.sub(r"\b(?:Baca\s+juga|Editor|Penulis|Pewarta|Sumber)\s*:\s*[^\.]+", "", text, flags=re.IGNORECASE)

    # Remove square bracket notes [...] and short acronym parentheses like (Pemdes), (MPR RI)
    text = re.sub(r"\[[^\]]*\]", "", text)
    text = re.sub(r"\s*\([A-Z0-9\s\.\-\/]{2,20}\)", "", text)
    # Remove any remaining parentheses characters cleanly
    text = text.replace("(", "").replace(")", "")

    # Replace ellipses & multiple punctuation with clean sentence stop
    text = text.replace("…", ".")
    text = re.sub(r"\.{2,}", ".", text)
    text = re.sub(r"[—–]+", ", ", text)
    text = re.sub(r"\s+([,\.\?\!])", r"\1", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def split_clean_sentences(text: str, max_chars: int = 430) -> str:
    if not text:
        return ""
    sentences = [s.strip() for s in re.split(r"(?<=[\.\!\?])\s+", text) if s.strip()]
    selected: list[str] = []
    total = 0
    for sentence in sentences:
        if len(sentence) < 12:
            continue
        if total + len(sentence) > max_chars and selected:
            break
        selected.append(sentence)
        total += len(sentence) + 1
        if len(selected) >= 3:
            break

    if not selected:
        trimmed = text[:max_chars].rsplit(" ", 1)[0].rstrip(",;:")
        return f"{trimmed}." if trimmed and not trimmed.endswith(".") else trimmed

    joined = " ".join(selected)
    if not joined.endswith((".", "!", "?")):
        joined += "."
    return joined


def fetch_firestore_voice_preference() -> str:
    env_voice = os.getenv("PRESENTER_VOICE", "duo").strip()
    fallback_voice = env_voice if env_voice in VALID_VOICES else "duo"

    project_id = os.getenv("FIREBASE_PROJECT_ID", "").strip()
    database_id = os.getenv("FIRESTORE_DATABASE_ID", "").strip()

    if (not project_id or not database_id) and FIREBASE_CONFIG_PATH.exists():
        try:
            cfg = json.loads(FIREBASE_CONFIG_PATH.read_text(encoding="utf-8"))
            project_id = project_id or str(cfg.get("projectId", "")).strip()
            database_id = database_id or str(cfg.get("firestoreDatabaseId", "(default)")).strip()
        except Exception as exc:
            print(f"[WARN] Could not parse firebase-applet-config.json: {exc}")

    if not project_id:
        return fallback_voice

    db_id = database_id or "(default)"
    url = (
        f"https://firestore.googleapis.com/v1/projects/{project_id}"
        f"/databases/{db_id}/documents/settings/ailive"
    )
    try:
        res = requests.get(url, timeout=8)
        if res.status_code == 200:
            doc = res.json()
            voice_val = (
                doc.get("fields", {})
                .get("presenterVoice", {})
                .get("stringValue", "")
                .strip()
            )
            if voice_val in VALID_VOICES:
                print(f"[INFO] Using presenterVoice from Firestore settings/ailive: {voice_val}")
                return voice_val
    except Exception as exc:
        print(f"[WARN] Firestore settings/ailive lookup skipped: {exc}")

    return fallback_voice


def resolve_segment_voice(voice_mode: str, index: int) -> tuple[str, str]:
    if voice_mode == "duo":
        # Segmen ganjil (1,3,5,7) -> Gadis, segmen genap (2,4,6,8) -> Ronny Paslan
        if index % 2 == 1:
            return "id-ID-GadisNeural", "Gadis"
        else:
            return "id-ID-ArdiNeural", "Ronny Paslan"
    if voice_mode in ("id-ID-RonnyPaslan", "ronny_paslan", "id-ID-ArdiNeural"):
        return "id-ID-ArdiNeural", "Ronny Paslan"
    return "id-ID-GadisNeural", "Gadis"


def build_fallback_script(
    title: str, category: str, body_text: str, index: int
) -> str:
    opener = SEGMENT_OPENERS[(index - 1) % len(SEGMENT_OPENERS)].format(category=category)
    closer = SEGMENT_CLOSERS[(index - 1) % len(SEGMENT_CLOSERS)]
    clean_title = clean_article_for_speech(title).rstrip(".")
    clean_body = split_clean_sentences(clean_article_for_speech(body_text), max_chars=400)
    return f"{opener} {clean_title}. {clean_body} {closer}".strip()


def generate_tv_script_with_gemini(
    title: str,
    category: str,
    body_text: str,
    api_key: str,
    index: int,
    presenter_name: str,
) -> str | None:
    if not api_key:
        return None
    opener = SEGMENT_OPENERS[(index - 1) % len(SEGMENT_OPENERS)].format(category=category)
    closer = SEGMENT_CLOSERS[(index - 1) % len(SEGMENT_CLOSERS)]
    clean_body = clean_article_for_speech(body_text)
    clean_title = clean_article_for_speech(title)

    try:
        from google import genai

        client = genai.Client(api_key=api_key)
        prompt = (
            "Anda adalah penulis naskah tutur penyiar berita televisi profesional untuk "
            "SamuderaKepri TV (Kepulauan Riau). Ubah berita berikut menjadi naskah tutur "
            "lisan yang hidup, sigap, berwibawa, dan enak didengar telinga pemirsa TV "
            "(bukan gaya tulisan koran), berdurasi 30-40 detik (85 sampai 110 kata).\n"
            "Aturan ketat:\n"
            f"- Pembawa acara segmen ini adalah {presenter_name}.\n"
            f'- Awali dengan variasi pembuka alami seperti: "{opener}"\n'
            f'- Akhiri dengan transisi penutup singkat seperti: "{closer}"\n'
            "- Gunakan kalimat pendek dan jelas yang mudah diucapkan TTS.\n"
            "- DILARANG menulis dateline media (seperti BATAM, SAMUDERAKEPRI.CO.ID), URL, tanda kurung singkatan, bullet, markdown, atau label 'Presenter:'.\n"
            "- Jangan mengarang fakta baru di luar isi artikel.\n\n"
            f"Kategori: {category}\n"
            f"Judul: {clean_title}\n"
            f"Isi Berita: {clean_body[:1600]}"
        )
        response = client.models.generate_content(
            model="gemini-2.5-flash",
            contents=prompt,
        )
        text = clean_article_for_speech(response.text or "")
        if len(text.split()) >= 25:
            return text
    except Exception as exc:
        print(f"[WARN] Gemini fallback triggered for '{clean_title[:40]}...': {exc}")
    return None


def extract_category(post: dict[str, Any]) -> str:
    embedded = post.get("_embedded", {})
    terms = embedded.get("wp:term", [])
    if isinstance(terms, list) and terms:
        first_group = terms[0]
        if isinstance(first_group, list) and first_group:
            name = first_group[0].get("name")
            if name:
                return clean_html_text(str(name))
    return "Berita Kepri"


def extract_image_url(post: dict[str, Any]) -> str:
    embedded = post.get("_embedded", {})
    media = embedded.get("wp:featuredmedia", [])
    if isinstance(media, list) and media:
        first = media[0]
        if isinstance(first, dict):
            sizes = first.get("media_details", {}).get("sizes", {})
            for key in ("large", "medium_large", "full"):
                if key in sizes and sizes[key].get("source_url"):
                    return str(sizes[key]["source_url"])
            if first.get("source_url"):
                return str(first["source_url"])
    return ""


def download_news_image(image_url: str, post_id: int) -> tuple[str, str]:
    """Download the featured news photo to public/broadcast/ for CORS-free same-origin rendering."""
    if not image_url:
        return "", ""

    ext = ".webp"
    lower_url = image_url.lower().split("?", 1)[0]
    for candidate_ext in (".webp", ".jpg", ".jpeg", ".png"):
        if lower_url.endswith(candidate_ext):
            ext = candidate_ext
            break

    try:
        res = requests.get(
            image_url,
            headers={"User-Agent": "SamuderaKepri-AILive-Bot/1.0 (+https://samuderakepri.net)"},
            timeout=15,
        )
        res.raise_for_status()
        content_type = res.headers.get("Content-Type", "").lower()
        if "jpeg" in content_type or "jpg" in content_type:
            ext = ".jpg"
        elif "png" in content_type:
            ext = ".png"
        elif "webp" in content_type:
            ext = ".webp"

        filename = f"img_{post_id}{ext}"
        out_path = OUTPUT_DIR / filename
        out_path.write_bytes(res.content)
        return f"/broadcast/{filename}", filename
    except Exception as exc:
        print(f"[WARN] Could not cache news image locally for {post_id}: {exc}")
        return "", ""


async def synthesize_audio(text: str, voice: str, out_path: Path) -> None:
    communicate = edge_tts.Communicate(text=text, voice=voice, rate="+4%")
    await communicate.save(str(out_path))


async def main() -> None:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    gemini_api_key = os.getenv("GEMINI_API_KEY", "").strip()
    voice_mode = fetch_firestore_voice_preference()

    print(f"[INFO] Fetching latest posts from {WP_API_URL} (voice_mode={voice_mode})")
    resp = requests.get(
        WP_API_URL,
        headers={
            "User-Agent": "SamuderaKepri-AILive-Bot/1.0 (+https://samuderakepri.net)",
            "Accept": "application/json",
        },
        timeout=30,
    )
    resp.raise_for_status()
    posts = resp.json()
    if not isinstance(posts, list) or not posts:
        raise RuntimeError("WordPress API returned empty or invalid post list.")

    active_filenames: set[str] = set()
    playlist_items: list[dict[str, Any]] = []

    for index, post in enumerate(posts[:8], start=1):
        post_id = int(post["id"])
        title = clean_html_text(post.get("title", {}).get("rendered", ""))
        category = extract_category(post)
        excerpt = clean_html_text(post.get("excerpt", {}).get("rendered", ""))
        content = clean_html_text(post.get("content", {}).get("rendered", ""))
        source_summary = content if len(content) > len(excerpt) else excerpt
        image_url = extract_image_url(post)
        link = str(post.get("link", "https://www.samuderakepri.co.id"))
        published_at = str(post.get("date_gmt") or post.get("date") or "")

        segment_voice, presenter_name = resolve_segment_voice(voice_mode, index)

        script = generate_tv_script_with_gemini(
            title=title,
            category=category,
            body_text=source_summary,
            api_key=gemini_api_key,
            index=index,
            presenter_name=presenter_name,
        )
        if not script:
            script = build_fallback_script(
                title=title,
                category=category,
                body_text=source_summary or excerpt,
                index=index,
            )

        audio_filename = f"news_{post_id}.mp3"
        audio_path = OUTPUT_DIR / audio_filename
        active_filenames.add(audio_filename)

        print(f"[INFO] ({index}/8) Generating TTS ({presenter_name} / {segment_voice}): {audio_filename}")
        for attempt in range(3):
            try:
                await synthesize_audio(script, segment_voice, audio_path)
                break
            except Exception as exc:
                if attempt == 2:
                    raise
                print(f"[WARN] edge-tts retry {attempt + 1} for {audio_filename}: {exc}")
                await asyncio.sleep(2)

        if gemini_api_key:
            time.sleep(0.5)

        local_image_url, image_filename = download_news_image(image_url, post_id)
        if image_filename:
            active_filenames.add(image_filename)

        playlist_items.append(
            {
                "id": post_id,
                "title": title,
                "category": category,
                "script": script,
                "voice": segment_voice,
                "presenterName": presenter_name,
                "imageUrl": image_url,
                "localImageUrl": local_image_url,
                "audioUrl": f"/broadcast/{audio_filename}",
                "link": link,
                "publishedAt": published_at,
            }
        )

    # Remove stale MP3 and image files so repository stays lightweight
    for pattern in ("news_*.mp3", "img_*"):
        for existing_asset in OUTPUT_DIR.glob(pattern):
            if existing_asset.name not in active_filenames:
                print(f"[INFO] Removing stale asset: {existing_asset.name}")
                existing_asset.unlink(missing_ok=True)

    payload = {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "station": "SamuderaKepri TV",
        "publisher": "PT Media Samudera Kepri",
        "voice": voice_mode,
        "items": playlist_items,
    }
    PLAYLIST_PATH.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(f"[DONE] Wrote {len(playlist_items)} items to {PLAYLIST_PATH}")


if __name__ == "__main__":
    asyncio.run(main())
