// Compiled worker fallback for public/diff.worker.js
// This is a simplified version that can be used when bundling fails

// Simple diff implementation for the worker
function diffLines(oldStr, newStr, options = {}) {
  const oldLines = oldStr.split('\n');
  const newLines = newStr.split('\n');
  const result = [];
  
  let i = 0, j = 0;
  
  while (i < oldLines.length || j < newLines.length) {
    if (i >= oldLines.length) {
      // Only new lines left
      result.push({ added: true, value: newLines.slice(j).join('\n') + '\n' });
      break;
    } else if (j >= newLines.length) {
      // Only old lines left
      result.push({ removed: true, value: oldLines.slice(i).join('\n') + '\n' });
      break;
    } else if (oldLines[i] === newLines[j]) {
      // Lines match
      result.push({ value: oldLines[i] + '\n' });
      i++;
      j++;
    } else {
      // Lines differ - find next match
      let oldEnd = i + 1;
      let newEnd = j + 1;
      
      // Simple heuristic: look ahead a few lines
      while (oldEnd < oldLines.length && newEnd < newLines.length && 
             oldEnd - i < 10 && newEnd - j < 10) {
        if (oldLines[oldEnd] === newLines[newEnd]) {
          break;
        }
        oldEnd++;
        newEnd++;
      }
      
      if (oldEnd < oldLines.length && newEnd < newLines.length && 
          oldLines[oldEnd] === newLines[newEnd]) {
        // Found a match
        if (i < oldEnd) {
          result.push({ removed: true, value: oldLines.slice(i, oldEnd).join('\n') + '\n' });
        }
        if (j < newEnd) {
          result.push({ added: true, value: newLines.slice(j, newEnd).join('\n') + '\n' });
        }
        i = oldEnd;
        j = newEnd;
      } else {
        // No match found, treat as different
        result.push({ removed: true, value: oldLines[i] + '\n' });
        result.push({ added: true, value: newLines[j] + '\n' });
        i++;
        j++;
      }
    }
  }
  
  return result;
}

self.addEventListener("message", (ev) => {
  const req = ev.data;
  if (!req || req.type !== "compute") {
    self.postMessage({
      type: "error",
      payload: { message: "unknown request" },
    });
    return;
  }
  
  const { leftText = "", rightText = "" } = req.payload;

  try {
    // Step 1: get the line diffs
    const parts = diffLines(
      String(leftText).replace(/\r\n/g, "\n"),
      String(rightText).replace(/\r\n/g, "\n")
    );

    // Process parts and send progress
    const partialChunks = [];
    let leftLineNum = 1;
    let rightLineNum = 1;
    let processedParts = 0;
    const totalParts = parts.length;
    const sendEvery = Math.max(1, Math.floor(totalParts / 20));

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      processedParts++;

      if (part.added) {
        const lines = part.value.split("\n");
        if (lines[lines.length - 1] === "") lines.pop();
        const rightLines = lines.map((t) => ({
          text: t,
          lineNumber: rightLineNum++,
        }));
        partialChunks.push({ type: "added", rightLines });
      } else if (part.removed) {
        const lines = part.value.split("\n");
        if (lines[lines.length - 1] === "") lines.pop();
        const leftLines = lines.map((t) => ({
          text: t,
          lineNumber: leftLineNum++,
        }));
        partialChunks.push({ type: "removed", leftLines });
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

      // Send progress
      if (processedParts % sendEvery === 0 || i === parts.length - 1) {
        const percent = Math.round((processedParts / totalParts) * 100);
        self.postMessage({
          type: "progress",
          payload: { chunks: partialChunks.splice(0), percent },
        });
      }
    }

    // Send final result
    const stats = {
      added: parts.filter(p => p.added).length,
      removed: parts.filter(p => p.removed).length,
      modified: 0, // Simplified for fallback
    };

    self.postMessage({
      type: "result",
      payload: { chunks: [], stats }
    });
  } catch (err) {
    self.postMessage({
      type: "error",
      payload: { message: err instanceof Error ? err.message : String(err) },
    });
  }
});
