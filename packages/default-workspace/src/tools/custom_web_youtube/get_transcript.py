#!/usr/bin/env python3
"""
YouTube transcript fetcher using youtube-transcript-api.
Usage: python get_transcript.py <video_id> [language]
"""
from youtube_transcript_api import YouTubeTranscriptApi
import json
import sys
import re

def get_transcript(video_id: str, language: str = "en"):
    try:
        api = YouTubeTranscriptApi()
        transcript = api.fetch(video_id, languages=[language, "en"])
        entries = [
            {
                "timestamp": format_time(entry.start),
                "text": sanitize_text(entry.text)
            }
            for entry in transcript
        ]
        return {
            "success": True,
            "video_id": video_id,
            "captions": entries,
            "count": len(entries)
        }
    except Exception as e:
        return {
            "success": False,
            "video_id": video_id,
            "error": str(e),
            "captions": []
        }

def format_time(seconds: float) -> str:
    """Format seconds as HH:MM:SS"""
    h = int(seconds // 3600)
    m = int((seconds % 3600) // 60)
    s = int(seconds % 60)
    return f"{h:02d}:{m:02d}:{s:02d}"

def sanitize_text(text: str) -> str:
    clean = text.replace("\n", " ")
    clean = re.sub(r"[\x00-\x1F\x7F\u2028\u2029]", " ", clean)
    clean = re.sub(r"\s+", " ", clean).strip()
    return clean

if __name__ == "__main__":
    video_id = sys.argv[1] if len(sys.argv) > 1 else "jNQXAC9IVRw"
    language = sys.argv[2] if len(sys.argv) > 2 else "en"
    result = get_transcript(video_id, language)
    print(json.dumps(result))
