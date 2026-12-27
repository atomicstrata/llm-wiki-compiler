/**
 * Transcript ingestion module.
 *
 * Handles three transcript source types:
 *   1. YouTube URLs — fetched via the youtube-transcript package.
 *   2. WebVTT (.vtt) — speaker/time markers preserved in output.
 *   3. SubRip (.srt) — speaker/time markers preserved in output.
 *   4. Plain-text (.txt) with speaker tags (e.g. "Speaker: text").
 *
 * Speaker and timing metadata are kept in the output so downstream
 * compilation can reference them. Content is returned as markdown.
 */

import { readFile } from "fs/promises";
import path from "path";
import { titleFromFilename, type IngestedSource } from "./shared.js";
// youtube-transcript exports proper ESM via its package.json `exports` map.
// Import from the package root; the "import" condition resolves to
// ./dist/esm/index.js and includes bundled .d.ts types.
import { YoutubeTranscript } from "youtube-transcript";

/** Pattern that identifies a YouTube URL. */
const YOUTUBE_URL_PATTERN = /^https?:\/\/(www\.)?(youtube\.com\/watch|youtu\.be\/)/;

/** A numeric line can be either an SRT cue number or caption text. */
const SRT_SEQUENCE_PATTERN = /^\d+$/;

/** Pattern for SRT/VTT timestamp lines. */
const TIMESTAMP_PATTERN = /\d{2}:\d{2}[:.]\d{2}/;

/** The settings after a WebVTT cue's times, which only place it on the screen. */
const VTT_CUE_SETTINGS_PATTERN = /(-->\s*\S+)\s.*$/;

/** A WebVTT voice tag, such as `<v Alice>` or `<v.loud Alice Smith>`. */
const VTT_VOICE_PATTERN = /<v(?:\.[^\s>]*)?[ \t]+([^>]+)>/g;

/** Any other WebVTT cue tag: styling, ruby, language or a word's time. */
const VTT_TAG_PATTERN = /<\/?(?:c|i|b|u|v|ruby|rt|lang)(?:[.\s][^>]*)?>|<(?:\d{2,}:)?\d{2}:\d{2}\.\d{3}>/g;

/** The character references that WebVTT writers use in cue text. */
const VTT_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&nbsp;": " ",
  "&lrm;": "",
  "&rlm;": "",
};

/** Number of milliseconds in one minute. */
const MS_PER_MINUTE = 60_000;

/** Number of milliseconds in one second. */
const MS_PER_SECOND = 1_000;

/** Check whether a source string is a YouTube URL. */
export function isYoutubeUrl(source: string): boolean {
  return YOUTUBE_URL_PATTERN.test(source);
}

/** Extract the YouTube video ID from a URL. */
function extractVideoId(url: string): string {
  const match = url.match(/(?:v=|youtu\.be\/)([^&?/]+)/);
  if (!match) {
    throw new Error(`Could not extract video ID from YouTube URL: ${url}`);
  }
  return match[1];
}

/** Format a millisecond offset as a "MM:SS" timestamp. */
function formatOffset(offsetMs: number): string {
  const minutes = Math.floor(offsetMs / MS_PER_MINUTE);
  const seconds = Math.floor((offsetMs % MS_PER_MINUTE) / MS_PER_SECOND);
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

/** Fetch and format a YouTube transcript as markdown. */
async function fetchYoutubeTranscript(url: string): Promise<IngestedSource> {
  const videoId = extractVideoId(url);
  const segments = await YoutubeTranscript.fetchTranscript(videoId);

  if (!segments || segments.length === 0) {
    throw new Error(`No transcript available for YouTube video: ${url}`);
  }

  const lines = segments.map((seg) => `[${formatOffset(seg.offset)}] ${seg.text}`);

  return {
    title: `YouTube Transcript ${videoId}`,
    content: lines.join("\n"),
  };
}

/** Decide whether a trimmed line is a VTT/SRT cue timestamp marker. */
function isCueTimestamp(trimmed: string): boolean {
  return TIMESTAMP_PATTERN.test(trimmed) && trimmed.includes("-->");
}

/**
 * Read a line of WebVTT cue text as plain text. A voice tag becomes the
 * `Speaker: text` form that the other transcript types use. References are
 * decoded last, so an escaped `&lt;i&gt;` stays text.
 */
function vttCueText(line: string): string {
  return line
    .replace(VTT_VOICE_PATTERN, (_, speaker: string) => `${speaker.trim()}: `)
    .replace(VTT_TAG_PATTERN, "")
    .replace(/&(?:amp|lt|gt|nbsp|lrm|rlm);/g, (reference) => VTT_ENTITIES[reference])
    .trim();
}

/** Parse a VTT file, preserving speaker cues and timestamps. */
function parseVtt(raw: string, filePath: string): IngestedSource {
  const lines = raw.split("\n");
  const output: string[] = [];
  let inCue = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === "WEBVTT" || trimmed === "") {
      inCue = false;
      continue;
    }
    if (isCueTimestamp(trimmed)) {
      output.push(`\n**[${trimmed.replace(VTT_CUE_SETTINGS_PATTERN, "$1")}]**`);
      inCue = true;
      continue;
    }
    const text = inCue ? vttCueText(trimmed) : "";
    if (text.length > 0) {
      output.push(text);
    }
  }

  return { title: titleFromFilename(filePath), content: output.join("\n").trim() };
}

/** Parse SRT, skipping only cue numbers directly before timestamps at block starts. */
function parseSrt(raw: string, filePath: string): IngestedSource {
  const lines = raw.split("\n");
  const output: string[] = [];

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    const isSequenceNumber =
      SRT_SEQUENCE_PATTERN.test(trimmed) &&
      (index === 0 || lines[index - 1].trim() === "") &&
      isCueTimestamp(lines[index + 1]?.trim() ?? "");
    if (trimmed === "" || isSequenceNumber) continue;
    if (isCueTimestamp(trimmed)) {
      output.push(`\n**[${trimmed}]**`);
      continue;
    }
    output.push(trimmed);
  }

  return { title: titleFromFilename(filePath), content: output.join("\n").trim() };
}

/** Parse a plain-text transcript, preserving speaker tags. */
function parsePlainTranscript(raw: string, filePath: string): IngestedSource {
  // Plain .txt transcripts are returned as-is; speaker lines like "Alice: ..."
  // are naturally readable.
  return { title: titleFromFilename(filePath), content: raw.trim() };
}

/**
 * Ingest a transcript source: a YouTube URL or a local .vtt/.srt/.txt file.
 *
 * @param source - YouTube URL or path to a transcript file.
 * @returns Title and markdown-formatted content with speaker/time markers.
 * @throws On network failure, missing transcript, or unsupported file type.
 */
export default async function ingestTranscript(source: string): Promise<IngestedSource> {
  if (isYoutubeUrl(source)) {
    return fetchYoutubeTranscript(source);
  }

  const ext = path.extname(source).toLowerCase();
  const raw = await readFile(source, "utf-8");

  if (ext === ".vtt") return parseVtt(raw, source);
  if (ext === ".srt") return parseSrt(raw, source);
  if (ext === ".txt") return parsePlainTranscript(raw, source);

  throw new Error(
    `Unsupported transcript file type "${ext}". Supported: .vtt, .srt, .txt`,
  );
}
