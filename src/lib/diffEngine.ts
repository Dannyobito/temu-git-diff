import { diffLines, diffWords } from "diff";

/**
 * Types for DiffModel
 */
export type Line = {
  text: string;
  lineNumber: number | null;
};

export type WordPiece = {
  value: string;
  added?: boolean;
  removed?: boolean;
};

export type ModifiedPair = {
  leftLineNumber: number | null;
  rightLineNumber: number | null;
  leftText: string;
  rightText: string;
  wordDiff: WordPiece[] | null;
  status: "equal" | "modified";
};

export type DiffChunk =
  | { type: "unchanged"; leftLines: Line[]; rightLines: Line[] }
  | { type: "added"; leftLines: Line[]; rightLines: Line[] }
  | { type: "removed"; leftLines: Line[]; rightLines: Line[] }
  | {
      type: "modified";
      leftLines: Line[];
      rightLines: Line[];
      pairs: ModifiedPair[];
    };

export type DiffModel = {
  chunks: DiffChunk[];
  stats: { added: number; removed: number; modified: number };
};

/**
 * computeDiffModel - two-stage diff: line-level then word-level for modified pairs
 */
export function computeDiffModel(
  textA = "",
  textB = "",
  opts?: { ignoreWhitespace?: boolean }
): DiffModel {
  const ignoreWhitespace = !!opts?.ignoreWhitespace;
  const a = String(textA).replace(/\r\n/g, "\n");
  const b = String(textB).replace(/\r\n/g, "\n");

  const lineDiffs = diffLines(a, b, { newlineIsToken: true, ignoreWhitespace });

  type RawChunk = {
    type: "unchanged" | "added" | "removed";
    value?: string;
    lines?: string[];
    leftLines?: Line[];
    rightLines?: Line[];
  };

  const chunks: RawChunk[] = [];

  let leftLineNum = 1;
  let rightLineNum = 1;

  for (const part of lineDiffs) {
    if (part.added) {
      const lines = part.value.split("\n");
      if (lines[lines.length - 1] === "") lines.pop();
      const rightLines = lines.map((t: string) => ({
        text: t,
        lineNumber: rightLineNum++,
      }));
      chunks.push({ type: "added", rightLines });
    } else if (part.removed) {
      const lines = part.value.split("\n");
      if (lines[lines.length - 1] === "") lines.pop();
      const leftLines = lines.map((t: string) => ({
        text: t,
        lineNumber: leftLineNum++,
      }));
      chunks.push({ type: "removed", leftLines });
    } else {
      const lines = part.value.split("\n");
      if (lines[lines.length - 1] === "") lines.pop();
      const leftLines = lines.map((t: string) => ({
        text: t,
        lineNumber: leftLineNum++,
      }));
      const rightLines = lines.map((t: string) => ({
        text: t,
        lineNumber: rightLineNum++,
      }));
      chunks.push({ type: "unchanged", leftLines, rightLines });
    }
  }

  // Merge removed+added into modified where adjacent
  const refined: DiffChunk[] = [];
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    if (
      c.type === "removed" &&
      i + 1 < chunks.length &&
      chunks[i + 1].type === "added"
    ) {
      const removed = c.leftLines ?? [];
      const added = chunks[i + 1].rightLines ?? [];
      // create modified chunk
      const pairs: ModifiedPair[] = [];
      const maxLen = Math.max(removed.length, added.length);
      for (let k = 0; k < maxLen; k++) {
        const la = removed[k]?.text ?? "";
        const rb = added[k]?.text ?? "";
        if (la === rb) {
          pairs.push({
            leftLineNumber: removed[k]?.lineNumber ?? null,
            rightLineNumber: added[k]?.lineNumber ?? null,
            leftText: la,
            rightText: rb,
            wordDiff: null,
            status: "equal",
          });
        } else {
          // word diff
          const wd = diffWords(la, rb) as WordPiece[];
          pairs.push({
            leftLineNumber: removed[k]?.lineNumber ?? null,
            rightLineNumber: added[k]?.lineNumber ?? null,
            leftText: la,
            rightText: rb,
            wordDiff: wd,
            status: "modified",
          });
        }
      }
      refined.push({
        type: "modified",
        leftLines: removed,
        rightLines: added,
        pairs,
      });
      i++; // skip next (the added chunk)
      continue;
    } else {
      // cast to DiffChunk
      if (c.type === "unchanged")
        refined.push({
          type: "unchanged",
          leftLines: c.leftLines!,
          rightLines: c.rightLines!,
        });
      else if (c.type === "added")
        refined.push({
          type: "added",
          leftLines: [],
          rightLines: c.rightLines!,
        });
      else
        refined.push({
          type: "removed",
          leftLines: c.leftLines!,
          rightLines: [],
        });
    }
  }

  const stats = {
    added: refined.reduce(
      (s, r) => s + (r.type === "added" ? r.rightLines.length : 0),
      0
    ),
    removed: refined.reduce(
      (s, r) => s + (r.type === "removed" ? r.leftLines.length : 0),
      0
    ),
    modified: refined.reduce(
      (s, r) => s + (r.type === "modified" ? r.pairs.length : 0),
      0
    ),
  };

  return { chunks: refined, stats };
}

/**
 * flattenDiffModel - produce a flat array of rows for virtualization.
 * Each row will include enough info for rendering (type, text, line numbers, chunk index, pair idx)
 */
export type FlatRow =
  | {
      kind: "context";
      text: string;
      leftLineNumber: number | null;
      rightLineNumber: number | null;
      chunkIndex: number;
    }
  | {
      kind: "added";
      text: string;
      rightLineNumber: number | null;
      chunkIndex: number;
    }
  | {
      kind: "removed";
      text: string;
      leftLineNumber: number | null;
      chunkIndex: number;
    }
  | {
      kind: "modified-left";
      text: string;
      leftLineNumber: number | null;
      chunkIndex: number;
      pairIndex: number;
    }
  | {
      kind: "modified-right";
      text: string;
      rightLineNumber: number | null;
      chunkIndex: number;
      pairIndex: number;
    };

export function flattenDiffModel(model: DiffModel): FlatRow[] {
  const rows: FlatRow[] = [];
  model.chunks.forEach((chunk, chunkIndex) => {
    if (chunk.type === "unchanged") {
      const len = chunk.leftLines.length;
      for (let i = 0; i < len; i++) {
        rows.push({
          kind: "context",
          text: chunk.leftLines[i].text,
          leftLineNumber: chunk.leftLines[i].lineNumber,
          rightLineNumber: chunk.rightLines[i].lineNumber,
          chunkIndex,
        });
      }
    } else if (chunk.type === "added") {
      chunk.rightLines.forEach((r) =>
        rows.push({
          kind: "added",
          text: r.text,
          rightLineNumber: r.lineNumber,
          chunkIndex,
        })
      );
    } else if (chunk.type === "removed") {
      chunk.leftLines.forEach((l) =>
        rows.push({
          kind: "removed",
          text: l.text,
          leftLineNumber: l.lineNumber,
          chunkIndex,
        })
      );
    } else if (chunk.type === "modified") {
      chunk.pairs.forEach((p, pairIndex) => {
        // left
        rows.push({
          kind: "modified-left",
          text: p.leftText,
          leftLineNumber: p.leftLineNumber,
          chunkIndex,
          pairIndex,
        });
        // right
        rows.push({
          kind: "modified-right",
          text: p.rightText,
          rightLineNumber: p.rightLineNumber,
          chunkIndex,
          pairIndex,
        });
      });
    }
  });
  return rows;
}
