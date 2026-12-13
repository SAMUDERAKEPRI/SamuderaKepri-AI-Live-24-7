#!/usr/bin/env python3
"""
SamuderaKepri AI Live 24/7 - Automated Broadcast Generator (100% Free Tier)
Fetches the 8 latest posts from samuderakepri.co.id WordPress REST API,
optionally polishes scripts via Gemini Free Tier, synthesizes Indonesian
TV anchor audio with edge-tts, cleans up stale MP3s, and writes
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
OUTPUT_DIR = Path(__file__).resolve().parent.parent / "public" / "broadcast"
PLAYLIST_PATH = OUTPUT_DIR / "playlist.json"
DEFAULT_VOICE = os.getenv("PRESENTER_VOICE", "id-ID-GadisNeural")
if DEFAULT_VOICE not in ("id-ID-GadisNeural", "id-ID-ArdiNeural"):
    DEFAULT_VOICE = "id-ID-GadisNeural"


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


def build_fallback_script(title: str, category: str, summary: str) -> str:
    clean_summary = summary.strip()
    if len(clean_summary) > 480:
        cut = clean_summary[:480]
        last_dot = cut.rfind(".")
        clean_summary = cut[: last_dot + 1] if last_dot > 180 else cut.rstrip() + "..."
    return (
        f"Pemirsa SamuderaKepri TV, informasi terkini dari kanal {category}. "
        f"{title}. "
        f"{clean_summary} "
        f"Demikian laporan redaksi SamuderaKepri, simak informasi selengkapnya di samuderakepri.co.id."
    )


def generate_tv_script_with_gemini(
    title: str, category: str, body_text: str, api_key: str
) -> str | None:
    if not api_key:
        return None
    try:
        from google import genai

        client = genai.Client(api_key=api_key)
        prompt = (
            "Anda adalah penulis naskah berita televisi untuk stasiun berita regional "
            "SamuderaKepri TV (Kepulauan Riau). Ubah artikel berikut menjadi naskah "
            "pembawa acara (presenter TV) berbahasa Indonesia yang lugas, formal, netral, "
            "dan enak didengar berdurasi sekitar 35-40 detik (90 sampai 115 kata).\n"
            "Aturan ketat:\n"
            "- Tulis dalam 1-2 paragraf kalimat utuh tanpa markdown, tanpa bullet, tanpa tanda kutip berlebih, dan tanpa label seperti 'Presenter:'.\n"
            "- Jangan mengarang fakta baru di luar sumber.\n"
            "- Awali dengan sapaan singkat seperti 'Pemirsa SamuderaKepri TV...' dan akhiri dengan penutup singkat.\n\n"
            f"Kategori: {category}\n"
            f"Judul: {title}\n"
            f"Ringkasan Artikel: {body_text[:1500]}"
        )
        response = client.models.generate_content(
            model="gemini-2.5-flash",
            contents=prompt,
        )
        text = (response.text or "").strip()
        text = re.sub(r"\s+", " ", text).strip()
        if len(text.split()) >= 25:
            return text
    except Exception as exc:
        print(f"[WARN] Gemini fallback triggered for '{title[:40]}...': {exc}")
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


async def synthesize_audio(text: str, voice: str, out_path: Path) -> None:
    communicate = edge_tts.Communicate(text=text, voice=voice, rate="+0%")
    await communicate.save(str(out_path))


async def main() -> None:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    gemini_api_key = os.getenv("GEMINI_API_KEY", "").strip()

    print(f"[INFO] Fetching latest posts from {WP_API_URL}")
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

        script = generate_tv_script_with_gemini(
            title=title,
            category=category,
            body_text=source_summary,
            api_key=gemini_api_key,
        )
        if not script:
            script = build_fallback_script(title, category, excerpt or source_summary)

        audio_filename = f"news_{post_id}.mp3"
        audio_path = OUTPUT_DIR / audio_filename
        active_filenames.add(audio_filename)

        print(f"[INFO] ({index}/8) Generating TTS audio: {audio_filename}")
        for attempt in range(3):
            try:
                await synthesize_audio(script, DEFAULT_VOICE, audio_path)
                break
            except Exception as exc:
                if attempt == 2:
                    raise
                print(f"[WARN] edge-tts retry {attempt + 1} for {audio_filename}: {exc}")
                await asyncio.sleep(2)

        if gemini_api_key:
            time.sleep(0.5)

        playlist_items.append(
            {
                "id": post_id,
                "title": title,
                "category": category,
                "script": script,
                "imageUrl": image_url,
                "audioUrl": f"/broadcast/{audio_filename}",
                "link": link,
                "publishedAt": published_at,
            }
        )

    # Remove stale MP3 files so repository stays lightweight
    for existing_mp3 in OUTPUT_DIR.glob("news_*.mp3"):
        if existing_mp3.name not in active_filenames:
            print(f"[INFO] Removing stale audio: {existing_mp3.name}")
            existing_mp3.unlink(missing_ok=True)

    payload = {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "station": "SamuderaKepri TV",
        "publisher": "PT Media Samudera Kepri",
        "voice": DEFAULT_VOICE,
        "items": playlist_items,
    }
    PLAYLIST_PATH.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(f"[DONE] Wrote {len(playlist_items)} items to {PLAYLIST_PATH}")


if __name__ == "__main__":
    asyncio.run(main())
