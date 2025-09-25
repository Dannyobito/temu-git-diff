// src/workers/diff.worker.ts
import { diffLines, diffWords } from "diff";

/**
 * Worker messages:
 * - request: { type: 'compute', payload: { leftText, rightText, opts } }
 * - progress: { type: 'progress', payload: { chunks: PartialChunk[], percent } }
 * - result: { type: 'result', payload: FullDiffPayload }
 * - error: { type: 'error', payload: { message } }
 *
 * PartialChunk is same as DiffChunk but may be incomplete; consumer will append.
 */

// Types (lightweight, not importing full types to avoid worker bundling issues)
type Line = { text: string; lineNumber: number };
type ModifiedPair = {
  leftText: string;
  rightText: string;
  leftLineNumber: number;
  rightLineNumber: number;
};
type PartialChunk =
  | { type: "unchanged"; leftLines: Line[]; rightLines: Line[] }
  | { type: "added"; rightLines: Line[]; leftLines?: Line[] }
  | { type: "removed"; leftLines: Line[]; rightLines?: Line[] }
  | {
      type: "modified";
      leftLines: Line[];
      rightLines: Line[];
      pairs?: ModifiedPair[];
    };

self.addEventListener("message", (ev: MessageEvent) => {
  const req = ev.data;
  if (!req || req.type !== "compute") {
    // unknown request
    self.postMessage({
      type: "error",
      payload: { message: "unknown request" },
    });
    return;
  }
  const { leftText = "", rightText = "" } = req.payload;

  try {
    // Step 1: get the line diffs from diffLines (this returns an array of parts)
    const parts = diffLines(
      String(leftText).replace(/\r\n/g, "\n"),
      String(rightText).replace(/\r\n/g, "\n"),
      { newlineIsToken: true }
    );

    // We'll process parts sequentially and send partial chunks every N parts
    const partialChunks: PartialChunk[] = [];
    let leftLineNum = 1;
    let rightLineNum = 1;
    let processedParts = 0;
    const totalParts = parts.length;
    const sendEvery = Math.max(1, Math.floor(totalParts / 20)); // send ~20 progress updates

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (part.added) {
        const lines = part.value.split("\n");
        if (lines[lines.length - 1] === "") lines.pop();
        const rightLines = lines.map((t) => ({
          text: t,
          lineNumber: rightLineNum++,
        }));
        partialChunks.push({ type: "added", leftLines: [], rightLines });
      } else if (part.removed) {
        const lines = part.value.split("\n");
        if (lines[lines.length - 1] === "") lines.pop();
        const leftLines = lines.map((t) => ({
          text: t,
          lineNumber: leftLineNum++,
        }));
        partialChunks.push({ type: "removed", leftLines, rightLines: [] });
      } else {
        const lines = part.value.split("\n");
        if (lines[lines.length - 1] === "") lines.pop();
        const leftLines = lines.map((t) => ({
          text: t,
          lineNumber: leftLineNum++,
        }));
        const rightLines = lines.map((t) => ({
          text: t,
          lineNumber: rightLineNum++,
        }));
        partialChunks.push({ type: "unchanged", leftLines, rightLines });
      }

      processedParts++;

      // send partial progress at intervals
      if (processedParts % sendEvery === 0 || i === parts.length - 1) {
        const percent = Math.round((processedParts / totalParts) * 100);
        // Post the partial set and percent
        self.postMessage({
          type: "progress",
          payload: { chunks: partialChunks.splice(0), percent },
        });
      }
    }

    // Now refine modified chunks: merge removed+added into modified when adjacent
    // The client will receive the partial chunks in order; for simplicity we will send a final 'result' with the fully refined model so client can finalize
    // Build the refined full model:
    const refined: PartialChunk[] = [];
    // NOTE: rebuild arrays by performing the same logic we used earlier but on full parts
    leftLineNum = 1;
    rightLineNum = 1;
    const fullChunks: PartialChunk[] = [];
    for (const part of parts) {
      if (part.added) {
        const lines = part.value.split("\n");
        if (lines[lines.length - 1] === "") lines.pop();
        const rightLines = lines.map((t) => ({
          text: t,
          lineNumber: rightLineNum++,
        }));
        fullChunks.push({ type: "added", rightLines });
      } else if (part.removed) {
        const lines = part.value.split("\n");
        if (lines[lines.length - 1] === "") lines.pop();
        const leftLines = lines.map((t) => ({
          text: t,
          lineNumber: leftLineNum++,
        }));
        fullChunks.push({ type: "removed", leftLines });
      } else {
        const lines = part.value.split("\n");
        if (lines[lines.length - 1] === "") lines.pop();
        const leftLines = lines.map((t) => ({
          text: t,
          lineNumber: leftLineNum++,
        }));
        const rightLines = lines.map((t) => ({
          text: t,
          lineNumber: rightLineNum++,
        }));
        fullChunks.push({ type: "unchanged", leftLines, rightLines });
      }
    }

    for (let i = 0; i < fullChunks.length; i++) {
      const c = fullChunks[i];
      if (
        c.type === "removed" &&
        i + 1 < fullChunks.length &&
        fullChunks[i + 1].type === "added"
      ) {
        const removed = c.leftLines ?? [];
        const added = fullChunks[i + 1].rightLines ?? [];
        // build pairs with word-diff for modified
        const pairs = [];
        const maxLen = Math.max(removed.length, added.length);
        for (let j = 0; j < maxLen; j++) {
          const la = removed[j]?.text ?? "";
          const rb = added[j]?.text ?? "";
          if (la === rb) {
            pairs.push({
              leftLineNumber: removed[j]?.lineNumber ?? null,
              rightLineNumber: added[j]?.lineNumber ?? null,
              leftText: la,
              rightText: rb,
              wordDiff: null,
              status: "equal",
            });
          } else {
            const wd = diffWords(la, rb);
            pairs.push({
              leftLineNumber: removed[j]?.lineNumber ?? null,
              rightLineNumber: added[j]?.lineNumber ?? null,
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
        i++; // skip next
      } else {
        if (c.type === "unchanged")
          refined.push({
            type: "unchanged",
            leftLines: c.leftLines,
            rightLines: c.rightLines,
          });
        else if (c.type === "added")
          refined.push({
            type: "added",
            leftLines: [],
            rightLines: c.rightLines,
          });
        else
          refined.push({
            type: "removed",
            leftLines: c.leftLines,
            rightLines: [],
          });
      }
    }

    // compute stats quickly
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
        (s, r) => s + (r.type === "modified" ? r.pairs?.length ?? 0 : 0),
        0
      ),
    };

    // final result
    self.postMessage({ type: "result", payload: { chunks: refined, stats } });
  } catch (err) {
    self.postMessage({
      type: "error",
      payload: { message: err instanceof Error ? err.message : String(err) },
    });
  }
});

export {};
