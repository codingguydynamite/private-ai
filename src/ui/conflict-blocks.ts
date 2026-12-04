import { isBinary, normalizeEol } from "../core/hash";
import type { ConflictData } from "../core/types";
import { colleagueChanges, yourChanges } from "./conflict-labels";

const startMarker = `<<<<<<<<<<<<<<< ${yourChanges}`;
const divider = `=============== ${colleagueChanges}`;
const endMarker = ">>>>>>>>>>>>>>> End conflict";

export interface ConflictBlock {
  line: number;
  start: number;
  end: number;
  local: string;
  remote: string;
}

function text(bytes?: Uint8Array): string {
  return bytes ? Buffer.from(normalizeEol(bytes)).toString("utf8") : "";
}

function renderBlock(local: string, remote: string): string {
  const section = (value: string) => value && !value.endsWith("\n") ? value + "\n" : value;
  return [startMarker, "\n", section(local), divider, "\n", section(remote), endMarker, "\n"].join("");
}

export function renderConflictDraft(conflict: ConflictData): string | undefined {
  if (conflict.kind !== "content" && conflict.kind !== "add-add") return;
  if ([conflict.local, conflict.base, conflict.remote].some((bytes) => bytes && isBinary(bytes))) return;
  if (!conflict.segments) return renderBlock(text(conflict.local), text(conflict.remote));
  return conflict.segments.map((segment) => segment.type === "text"
    ? segment.text : renderBlock(segment.local, segment.remote)).join("");
}

export function conflictBlocks(draft: string): ConflictBlock[] {
  const blocks: ConflictBlock[] = [];
  let block: Omit<ConflictBlock, "end"> | undefined;
  let part: "local" | "remote" = "local";
  let line = 0;
  for (const match of draft.matchAll(/[^\n]*\n|[^\n]+$/g)) {
    const value = match[0];
    const marker = value.replace(/\r?\n$/, "");
    if (marker === startMarker) {
      block = { line, start: match.index, local: "", remote: "" };
      part = "local";
    } else if (block) {
      if (marker === divider && part === "local") part = "remote";
      else if (marker === endMarker) {
        if (part === "remote") blocks.push({ ...block, end: match.index + value.length });
        block = undefined;
      } else block[part] += value;
    }
    ++line;
  }
  return blocks;
}

export function conflictBlockEdit(block: ConflictBlock, side: "local" | "remote") {
  return { start: block.start, end: block.end, text: block[side] };
}
