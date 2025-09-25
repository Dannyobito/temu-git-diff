"use client";

import React, { useEffect, useRef, useState, useMemo } from "react";
import AutoSizer from "react-virtualized-auto-sizer";
import {
  List,
  CellMeasurer,
  CellMeasurerCache,
  ListRowRenderer,
} from "react-virtualized";
import { DiffModel } from "../../lib/diffEngine";
import { exportToMarkdown, exportToPDF } from "../../utils/export";
import { diffWords, Change } from "diff";

type PartialChunk = {
  type: string;
  leftLines?: { text: string; lineNumber: number }[];
  rightLines?: { text: string; lineNumber: number }[];
  pairs?: {
    leftText: string;
    rightText: string;
    leftLineNumber: number;
    rightLineNumber: number;
  }[];
};
type WorkerMessage =
  | { type: "progress"; payload: { chunks: PartialChunk[]; percent: number } }
  | { type: "result"; payload: DiffModel }
  | { type: "error"; payload: { message: string } };

function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Simple RTF parser to extract plain text
function parseRTF(rtfContent: string): string {
  // First, handle RTF line breaks and paragraphs
  let text = rtfContent
    // Convert RTF line breaks to actual line breaks
    .replace(/\\par\b/g, "\n") // \par = paragraph break
    .replace(/\\line\b/g, "\n") // \line = line break
    .replace(/\\tab\b/g, "\t") // \tab = tab character
    // Remove RTF control words but preserve structure
    .replace(/\\[a-zA-Z]+\d*\s?/g, "") // Remove control words like \rtf1, \ansi, etc.
    .replace(/\\[^a-zA-Z\n]/g, "") // Remove control symbols but keep line breaks
    .replace(/[{}]/g, "") // Remove braces
    .replace(/\\\\/g, "\\") // Handle escaped backslashes
    .replace(/\\'/g, "'") // Handle escaped quotes
    .replace(/\\$/gm, "") // Remove trailing backslashes at end of lines
    // Clean up excessive whitespace but preserve line structure
    .replace(/[ \t]+/g, " ") // Normalize spaces and tabs to single space
    .replace(/\n\s*\n/g, "\n") // Remove empty lines
    .trim();

  return text;
}

// Enhanced word diffing that better handles whitespace
function enhancedDiffWords(left: string, right: string): Change[] {
  // Use diffWords with ignoreWhitespace option for better word boundary detection
  const options = {
    ignoreWhitespace: false, // We want to preserve whitespace structure
    ignoreCase: false,
  };

  // First, let's clean up any remaining RTF artifacts
  const cleanLeft = left.replace(/\\+$/, "").trim();
  const cleanRight = right.replace(/\\+$/, "").trim();

  return diffWords(cleanLeft, cleanRight, options);
}

/* Simple flatten function for partial chunks (keeps minimal shape so we can render rows) */
function flattenChunksToRows(chunks: PartialChunk[]) {
  const rows: {
    text: string;
    kind: string;
    leftLineNumber?: number | null;
    rightLineNumber?: number | null;
    leftText?: string;
    rightText?: string;
    chunkIndex?: number;
    pairIndex?: number;
  }[] = [];
  chunks.forEach((chunk: PartialChunk) => {
    if (chunk.type === "unchanged" && chunk.leftLines && chunk.rightLines) {
      for (let i = 0; i < chunk.leftLines.length; i++) {
        rows.push({
          text: chunk.leftLines[i].text,
          kind: "context",
          leftLineNumber: chunk.leftLines[i].lineNumber,
          rightLineNumber: chunk.rightLines[i].lineNumber,
        });
      }
    } else if (chunk.type === "added" && chunk.rightLines) {
      for (const r of chunk.rightLines)
        rows.push({
          text: r.text,
          kind: "added",
          rightLineNumber: r.lineNumber,
        });
    } else if (chunk.type === "removed" && chunk.leftLines) {
      for (const l of chunk.leftLines)
        rows.push({
          text: l.text,
          kind: "removed",
          leftLineNumber: l.lineNumber,
        });
    } else if (chunk.type === "modified" && chunk.pairs) {
      // Create single rows for modified lines that will handle both sides
      for (let i = 0; i < chunk.pairs.length; i++) {
        const p = chunk.pairs[i];
        rows.push({
          text: p.rightText, // Use right text as base for inline view
          kind: "modified",
          leftLineNumber: p.leftLineNumber,
          rightLineNumber: p.rightLineNumber,
          // Add extra data for word-level diffing
          leftText: p.leftText,
          rightText: p.rightText,
          chunkIndex: chunks.indexOf(chunk),
          pairIndex: i,
        });
      }
    }
  });
  return rows;
}

/* Convert modified rows to separate removed/added rows for inline view */
function convertRowsForInlineView(rows: any[]) {
  const newRows: any[] = [];
  for (const row of rows) {
    if (row.kind === "modified" && row.leftText && row.rightText) {
      // Split modified row into separate removed and added rows
      newRows.push({
        ...row,
        text: row.leftText,
        kind: "removed",
        rightLineNumber: undefined,
      });
      newRows.push({
        ...row,
        text: row.rightText,
        kind: "added",
        leftLineNumber: undefined,
      });
    } else {
      newRows.push(row);
    }
  }
  return newRows;
}

/* toolbar styles (simple) */
const toolbarStyle: React.CSSProperties = {
  display: "flex",
  gap: 8,
  alignItems: "center",
  padding: "8px 12px",
  borderRadius: 6,
  background: "#fff",
  boxShadow: "0 2px 6px rgba(0,0,0,0.04)",
  marginBottom: 12,
  transition: "box-shadow .2s ease",
};

export default function DiffAppClient() {
  const [leftText, setLeftText] = useState<string>("");
  const [rightText, setRightText] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [rows, setRows] = useState<
    {
      text: string;
      kind: string;
      leftLineNumber?: number | null;
      rightLineNumber?: number | null;
      leftText?: string;
      rightText?: string;
      chunkIndex?: number;
      pairIndex?: number;
    }[]
  >([]); // progressive flattened rows
  const [finalModel, setFinalModel] = useState<DiffModel | null>(null);
  const [search, setSearch] = useState("");
  const [currentSearchIndex, setCurrentSearchIndex] = useState<number | null>(
    null
  );
  const [viewMode, setViewMode] = useState<"side-by-side" | "inline">(
    "side-by-side"
  );
  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(
    new Set()
  );

  // Compute rows based on view mode
  const displayRows = useMemo(() => {
    if (viewMode === "inline") {
      return convertRowsForInlineView(rows);
    }
    return rows;
  }, [rows, viewMode]);
  const listRef = useRef<List | null>(null);
  const workerRef = useRef<Worker | null>(null);

  // CellMeasurer cache for dynamic heights
  const cacheRef = useRef(
    new CellMeasurerCache({
      fixedWidth: true,
      defaultHeight: 28,
    })
  );

  // Factor out the message setup into a helper
  const setupWorker = (w: Worker) => {
    w.onmessage = (ev: MessageEvent<WorkerMessage>) => {
      const msg = ev.data;
      if (!msg) return;
      if (msg.type === "progress") {
        const { chunks, percent } = msg.payload;
        setProgress(percent);
        // flatten chunks and append to rows
        const newRows = flattenChunksToRows(chunks);
        setRows((r) => {
          cacheRef.current.clearAll(); // heights may change
          return r.concat(newRows);
        });
      } else if (msg.type === "result") {
        setFinalModel(msg.payload);
        // replace rows with final flattened model for correctness
        const finalRows = flattenChunksToRows(
          msg.payload.chunks as PartialChunk[]
        );
        cacheRef.current.clearAll();
        setRows(finalRows);
        setProgress(null);
      } else if (msg.type === "error") {
        setError(msg.payload.message);
        setProgress(null);
      }
    };
  };

  useEffect(() => {
    // create worker
    if (typeof window === "undefined") return;

    try {
      // Try bundler-friendly import
      const w = new Worker(
        new URL("../../workers/diff.worker.ts", import.meta.url),
        { type: "module" }
      );
      setupWorker(w);
      workerRef.current = w;
    } catch (err) {
      console.warn("Worker bundling failed, falling back to public/ path", err);

      try {
        const w = new Worker("/diff.worker.js"); // must place built worker in /public
        setupWorker(w);
        workerRef.current = w;
      } catch (err2) {
        console.error(
          "Worker fallback also failed, computing on main thread.",
          err2
        );
        workerRef.current = null;
      }
    }

    return () => {
      if (workerRef.current) {
        workerRef.current.terminate();
        workerRef.current = null;
      }
    };
  }, []);

  // Load sample files at mount - try RTF first, fallback to TXT
  useEffect(() => {
    // Try RTF files first
    fetch("/test-files/version1.rtf")
      .then((r) => r.text())
      .then((t) => {
        const parsedText = parseRTF(t);
        setLeftText(parsedText);
      })
      .catch(() => {
        // Fallback to TXT if RTF fails
        fetch("/test-files/version1.txt")
          .then((r) => r.text())
          .then((t) => setLeftText(t));
      });

    fetch("/test-files/version2.rtf")
      .then((r) => r.text())
      .then((t) => {
        const parsedText = parseRTF(t);
        setRightText(parsedText);
      })
      .catch(() => {
        // Fallback to TXT if RTF fails
        fetch("/test-files/version2.txt")
          .then((r) => r.text())
          .then((t) => setRightText(t));
      });
  }, []);

  // Kick off diff when texts change
  useEffect(() => {
    setError(null);
    setRows([]);
    setFinalModel(null);
    cacheRef.current.clearAll();
    if (!leftText && !rightText) return;

    // basic checks
    if (!leftText.trim() || !rightText.trim()) {
      setError("One of the files is empty.");
      return;
    }
    const sizeMB =
      (new Blob([leftText]).size + new Blob([rightText]).size) / (1024 * 1024);
    if (sizeMB > 10) {
      setError("Files too large (>10MB). Please use smaller files.");
      return;
    }

    setProgress(1);
    if (workerRef.current) {
      workerRef.current.postMessage({
        type: "compute",
        payload: { leftText, rightText },
      });
    } else {
      // Fallback: compute on main thread in chunks (simple simulation)
      setTimeout(() => {
        try {
          // lazy import computeDiffModel to avoid bundling mismatch
          import("../../lib/diffEngine").then((mod) => {
            const model = mod.computeDiffModel(leftText, rightText);
            const flattened = flattenChunksToRows(
              model.chunks as PartialChunk[]
            );
            setRows(flattened);
            setFinalModel(model);
            setProgress(null);
          });
        } catch {
          setError("Failed computing diff on main thread.");
          setProgress(null);
        }
      }, 100);
    }
  }, [leftText, rightText]);

  // Helper function to toggle collapsed sections
  const toggleSection = (sectionId: string) => {
    const newCollapsed = new Set(collapsedSections);
    if (newCollapsed.has(sectionId)) {
      newCollapsed.delete(sectionId);
    } else {
      newCollapsed.add(sectionId);
    }
    setCollapsedSections(newCollapsed);
  };

  // Helper function for true word-level diff rendering
  const renderWordDiff = (
    text: string,
    kind: string,
    row?: any,
    isLeftSide?: boolean
  ) => {
    // For modified lines, perform word-level diff using the leftText and rightText from the row
    if (kind === "modified" && row && row.leftText && row.rightText) {
      const leftText = row.leftText;
      const rightText = row.rightText;

      // Perform word-level diff between left and right
      const wordDiff = enhancedDiffWords(leftText, rightText);

      // For side-by-side view, show the appropriate content for each side
      return wordDiff.map((change: Change, i: number) => {
        let style: React.CSSProperties = {};
        let shouldShow = true;

        if (isLeftSide !== undefined) {
          // SIDE-BY-SIDE VIEW
          if (isLeftSide) {
            // LEFT SIDE: Show original content (unchanged + removed words)
            if (change.removed) {
              // Highlight removed words in red with strikethrough
              style = {
                backgroundColor: "#f8d7da",
                color: "#721c24",
                // textDecoration: "line-through",
                fontWeight: "bold",
                padding: "2px 4px",
                borderRadius: "3px",
                margin: "0 1px",
              };
            } else if (!change.added && !change.removed) {
              // Show unchanged words normally
              style = {
                color: "#495057",
              };
            } else {
              // Don't show added words on left side
              shouldShow = false;
            }
          } else {
            // RIGHT SIDE: Show modified content (unchanged + added words)
            if (change.added) {
              // Highlight added words in green
              style = {
                backgroundColor: "#d4edda",
                color: "#155724",
                fontWeight: "bold",
                padding: "2px 4px",
                borderRadius: "3px",
                margin: "0 1px",
              };
            } else if (!change.added && !change.removed) {
              // Show unchanged words normally
              style = {
                color: "#495057",
              };
            } else {
              // Don't show removed words on right side
              shouldShow = false;
            }
          }
        } else {
          // INLINE VIEW: Show all changes in one line
          if (change.added) {
            style = {
              backgroundColor: "#d4edda",
              color: "#155724",
              fontWeight: "bold",
              padding: "2px 4px",
              borderRadius: "3px",
              margin: "0 1px",
            };
          } else if (change.removed) {
            style = {
              backgroundColor: "#f8d7da",
              color: "#721c24",
              // textDecoration: "line-through",
              fontWeight: "bold",
              padding: "2px 4px",
              borderRadius: "3px",
              margin: "0 1px",
            };
          } else {
            // Unchanged words
            style = {
              color: "#495057",
            };
          }
        }

        // Apply search highlighting if needed
        if (
          shouldShow &&
          search &&
          change.value.toLowerCase().includes(search.toLowerCase())
        ) {
          style = {
            ...style,
            backgroundColor: "#ffeb3b",
            fontWeight: "bold",
          };
        }

        return shouldShow ? (
          <span key={i} style={style}>
            {change.value}
          </span>
        ) : null;
      });
    }

    // For simple added/removed lines, apply basic coloring
    if (!search) {
      if (kind.includes("added")) {
        return (
          <span
            style={{
              backgroundColor: "#d4edda",
              color: "#155724",
              padding: "2px 4px",
              borderRadius: "3px",
            }}
          >
            {text}
          </span>
        );
      } else if (kind.includes("removed")) {
        return (
          <span
            style={{
              backgroundColor: "#f8d7da",
              color: "#721c24",
              // textDecoration: "line-through",
              padding: "2px 4px",
              borderRadius: "3px",
            }}
          >
            {text}
          </span>
        );
      } else {
        return <span style={{ color: "#495057" }}>{text}</span>;
      }
    } else {
      // Apply search highlighting
      const parts = String(text).split(
        new RegExp(`(${escapeRegExp(search)})`, "gi")
      );
      return parts.map((p, i) => {
        const isMatch = p.toLowerCase() === search.toLowerCase();
        let baseStyle: React.CSSProperties = { color: "#495057" };

        if (kind.includes("added")) {
          baseStyle = { backgroundColor: "#d4edda", color: "#155724" };
        } else if (kind.includes("removed")) {
          baseStyle = {
            backgroundColor: "#f8d7da",
            color: "#721c24",
            // textDecoration: "line-through",
          };
        }

        if (isMatch) {
          baseStyle = {
            ...baseStyle,
            backgroundColor: "#ffeb3b",
            padding: "2px",
            fontWeight: "bold",
          };
        }

        return (
          <span key={i} style={baseStyle}>
            {p}
          </span>
        );
      });
    }
  };

  // Helper function for inline word-level diff rendering
  const renderInlineWordDiff = (text: string, kind: string, row?: any) => {
    // For removed/added lines that come from modified chunks, show word-level diff
    if (
      (kind === "removed" || kind === "added") &&
      row &&
      row.leftText &&
      row.rightText
    ) {
      const leftText = row.leftText;
      const rightText = row.rightText;

      // Perform word-level diff between left and right
      const wordDiff = enhancedDiffWords(leftText, rightText);

      // For removed lines, show only unchanged and removed words
      // For added lines, show only unchanged and added words
      const isRemovedLine = kind === "removed";

      return wordDiff.map((change: Change, i: number) => {
        let style: React.CSSProperties = {};
        let shouldShow = true;

        if (isRemovedLine) {
          // REMOVED LINE: Show unchanged + removed words only
          if (change.removed) {
            style = {
              backgroundColor: "#f8d7da",
              color: "#721c24",
              // textDecoration: "line-through",
              fontWeight: "bold",
              padding: "2px 4px",
              borderRadius: "3px",
              margin: "0 1px",
            };
          } else if (!change.added && !change.removed) {
            // Unchanged words
            style = {
              color: "#495057",
            };
          } else {
            // Don't show added words on removed line
            shouldShow = false;
          }
        } else {
          // ADDED LINE: Show unchanged + added words only
          if (change.added) {
            style = {
              backgroundColor: "#d4edda",
              color: "#155724",
              fontWeight: "bold",
              padding: "2px 4px",
              borderRadius: "3px",
              margin: "0 1px",
            };
          } else if (!change.added && !change.removed) {
            // Unchanged words
            style = {
              color: "#495057",
            };
          } else {
            // Don't show removed words on added line
            shouldShow = false;
          }
        }

        // Apply search highlighting if needed
        if (
          shouldShow &&
          search &&
          change.value.toLowerCase().includes(search.toLowerCase())
        ) {
          style = {
            ...style,
            backgroundColor: "#ffeb3b",
            fontWeight: "bold",
          };
        }

        return shouldShow ? (
          <span key={i} style={style}>
            {change.value}
          </span>
        ) : null;
      });
    }

    // Fallback to regular renderWordDiff for non-modified lines
    return renderWordDiff(text, kind, row);
  };

  // Inline view row renderer
  const inlineRowRenderer: ListRowRenderer = ({
    key,
    index,
    style,
    parent,
  }) => {
    const r = displayRows[index];
    const text: string = r?.text ?? "";
    const kind: string = r?.kind ?? "context";
    const leftNum = r?.leftLineNumber ?? "";
    const rightNum = r?.rightLineNumber ?? "";

    const bg = kind.includes("added")
      ? "#e6ffed"
      : kind.includes("removed")
      ? "#ffecec"
      : kind.includes("modified")
      ? "#fff7e6"
      : "transparent";

    const prefix = kind.includes("added")
      ? "+ "
      : kind.includes("removed")
      ? "- "
      : "";

    // const textDecoration = kind.includes("removed") ? "line-through" : "none";
    const textDecoration = kind.includes("removed") ? "none" : "none";

    return (
      <CellMeasurer
        cache={cacheRef.current}
        columnIndex={0}
        key={key}
        parent={parent}
        rowIndex={index}
      >
        <div
          style={{
            ...style,
            display: "flex",
            gap: 12,
            padding: "6px 8px",
            background: bg,
            alignItems: "flex-start",
            fontFamily: "monospace",
            whiteSpace: "pre-wrap",
            borderLeft: kind.includes("added")
              ? "4px solid #28a745"
              : kind.includes("removed")
              ? "4px solid #dc3545"
              : kind.includes("modified")
              ? "4px solid #ffc107"
              : "4px solid transparent",
          }}
        >
          <div
            style={{
              width: 80,
              textAlign: "right",
              color: "#666",
              paddingRight: 8,
            }}
          >
            {leftNum || rightNum}
          </div>
          <div style={{ flex: 1, textDecoration }}>
            <span
              style={{
                color: kind.includes("added")
                  ? "#28a745"
                  : kind.includes("removed")
                  ? "#dc3545"
                  : "inherit",
                fontWeight:
                  kind.includes("added") || kind.includes("removed")
                    ? "bold"
                    : "normal",
              }}
            >
              {prefix}
            </span>
            {renderInlineWordDiff(text, kind, r)}
          </div>
        </div>
      </CellMeasurer>
    );
  };

  // Side-by-side view row renderer
  const sideBySideRowRenderer: ListRowRenderer = ({
    key,
    index,
    style,
    parent,
  }) => {
    const r = displayRows[index];
    const text: string = r?.text ?? "";
    const kind: string = r?.kind ?? "context";
    const leftNum = r?.leftLineNumber ?? "";
    const rightNum = r?.rightLineNumber ?? "";

    // For side-by-side, we need to show both left and right content
    let leftText: string;
    let rightText: string;

    if (kind === "modified" && r.leftText && r.rightText) {
      // For modified lines, use the actual left and right text
      leftText = r.leftText;
      rightText = r.rightText;
    } else {
      // For other kinds, use the old logic
      leftText = kind.includes("added") ? "" : text;
      rightText = kind.includes("removed") ? "" : text;
    }

    // Enhanced background colors for better visual distinction
    const leftBg = kind.includes("removed")
      ? "#ffeaea" // Light red for removed
      : kind.includes("modified")
      ? "#fff8e1" // Light yellow for modified
      : kind.includes("context")
      ? "#f8f9fa" // Very light gray for context
      : "transparent";
    const rightBg = kind.includes("added")
      ? "#eafaf1" // Light green for added
      : kind.includes("modified")
      ? "#fff8e1" // Light yellow for modified
      : kind.includes("context")
      ? "#f8f9fa" // Very light gray for context
      : "transparent";

    return (
      <CellMeasurer
        cache={cacheRef.current}
        columnIndex={0}
        key={key}
        parent={parent}
        rowIndex={index}
      >
        <div
          style={{
            ...style,
            display: "flex",
            fontFamily: "monospace",
            whiteSpace: "pre-wrap",
            borderBottom: "1px solid #e0e0e0",
          }}
        >
          {/* Left side */}
          <div style={{ flex: 1, display: "flex", background: leftBg }}>
            <div
              style={{
                width: 60,
                textAlign: "right",
                color: "#666",
                padding: "6px 8px",
                borderRight: "1px solid #e0e0e0",
                backgroundColor: "#f5f5f5",
              }}
            >
              {leftNum}
            </div>
            <div
              style={{
                flex: 1,
                padding: "6px 8px",
                textDecoration: kind.includes("removed")
                  ? "line-through"
                  : "none",
              }}
            >
              {renderWordDiff(leftText, kind, r, true)}
            </div>
          </div>

          {/* Right side */}
          <div style={{ flex: 1, display: "flex", background: rightBg }}>
            <div
              style={{
                width: 60,
                textAlign: "right",
                color: "#666",
                padding: "6px 8px",
                borderRight: "1px solid #e0e0e0",
                backgroundColor: "#f5f5f5",
              }}
            >
              {rightNum}
            </div>
            <div style={{ flex: 1, padding: "6px 8px" }}>
              {renderWordDiff(rightText, kind, r, false)}
            </div>
          </div>
        </div>
      </CellMeasurer>
    );
  };

  // simple toolbar actions
  const doExportMarkdown = () => {
    if (!finalModel) {
      // create a minimal model from current rows (fallback)
      const md = rows.map((r) => r.text).join("\n");
      const blob = new Blob([md], { type: "text/markdown" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "diff.md";
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      return;
    }
    const md = exportToMarkdown(finalModel);
    const blob = new Blob([md], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "diff.md";
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const doExportPDF = () => {
    if (!finalModel) {
      alert("Please wait until diff finishes before exporting PDF.");
      return;
    }
    exportToPDF(finalModel, "diff-export.pdf");
  };

  return (
    <div>
      <div style={toolbarStyle}>
        <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <span style={{ fontSize: 13, color: "#444" }}>Original</span>
          <input
            type="file"
            accept=".txt,.md,.rtf"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              const reader = new FileReader();
              reader.onload = () => {
                let content = String(reader.result);
                // Check if it's an RTF file and parse it
                if (
                  f.name.toLowerCase().endsWith(".rtf") ||
                  content.startsWith("{\\rtf")
                ) {
                  content = parseRTF(content);
                }
                setLeftText(content);
              };
              reader.readAsText(f);
            }}
          />
        </label>

        <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <span style={{ fontSize: 13, color: "#444" }}>Edited</span>
          <input
            type="file"
            accept=".txt,.md,.rtf"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              const reader = new FileReader();
              reader.onload = () => {
                let content = String(reader.result);
                // Check if it's an RTF file and parse it
                if (
                  f.name.toLowerCase().endsWith(".rtf") ||
                  content.startsWith("{\\rtf")
                ) {
                  content = parseRTF(content);
                }
                setRightText(content);
              };
              reader.readAsText(f);
            }}
          />
        </label>

        <button
          onClick={() => {
            setLeftText("");
            setRightText("");
            setRows([]);
            setFinalModel(null);
            setProgress(null);
            setError("");
            setSearch("");
            setCurrentSearchIndex(null);
            // Clear file inputs
            const fileInputs = document.querySelectorAll(
              'input[type="file"]'
            ) as NodeListOf<HTMLInputElement>;
            fileInputs.forEach((input) => (input.value = ""));
          }}
          style={{ marginLeft: "auto" }}
        >
          Clear
        </button>
        <button
          onClick={() =>
            setViewMode(viewMode === "side-by-side" ? "inline" : "side-by-side")
          }
          style={{
            backgroundColor:
              viewMode === "side-by-side" ? "#e3f2fd" : "#f3e5f5",
            border: "1px solid #ccc",
            borderRadius: "4px",
            padding: "8px 12px",
            cursor: "pointer",
          }}
        >
          {viewMode === "side-by-side"
            ? "Switch to Inline"
            : "Switch to Side-by-Side"}
        </button>
        <button onClick={doExportMarkdown}>Export MD</button>
        <button onClick={doExportPDF}>Export PDF</button>
      </div>

      {/* Streaming indicator */}
      {progress !== null && !finalModel && (
        <div
          style={{
            background: "#fff7e6",
            padding: "6px 12px",
            border: "1px solid #ffe58f",
            borderRadius: 4,
            marginBottom: 12,
            fontSize: 13,
            transition: "opacity .3s ease",
          }}
        >
          Streaming diff — partial results shown ({progress}%)
        </div>
      )}

      <div style={{ marginBottom: 12, display: "flex", gap: 8 }}>
        <div style={{ display: "flex", gap: "4px", alignItems: "center" }}>
          <input
            placeholder="Search..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ padding: 8, width: 200 }}
          />
          {search && (
            <>
              <button
                onClick={() => {
                  // Find previous match
                  const matches = rows
                    .map((r, i) => ({ row: r, index: i }))
                    .filter(({ row }) =>
                      row.text.toLowerCase().includes(search.toLowerCase())
                    );
                  if (matches.length > 0) {
                    const currentIndex = matches.findIndex(
                      ({ index }) => index >= (currentSearchIndex || 0)
                    );
                    const prevIndex =
                      currentIndex > 0 ? currentIndex - 1 : matches.length - 1;
                    const targetIndex = matches[prevIndex].index;
                    setCurrentSearchIndex(targetIndex);
                    listRef.current?.scrollToRow(targetIndex);
                  }
                }}
                style={{ padding: "4px 8px", fontSize: "12px" }}
                title="Previous match"
              >
                ↑
              </button>
              <button
                onClick={() => {
                  // Find next match
                  const matches = rows
                    .map((r, i) => ({ row: r, index: i }))
                    .filter(({ row }) =>
                      row.text.toLowerCase().includes(search.toLowerCase())
                    );
                  if (matches.length > 0) {
                    const currentIndex = matches.findIndex(
                      ({ index }) => index > (currentSearchIndex || -1)
                    );
                    const nextIndex = currentIndex >= 0 ? currentIndex : 0;
                    const targetIndex = matches[nextIndex].index;
                    setCurrentSearchIndex(targetIndex);
                    listRef.current?.scrollToRow(targetIndex);
                  }
                }}
                style={{ padding: "4px 8px", fontSize: "12px" }}
                title="Next match"
              >
                ↓
              </button>
            </>
          )}
        </div>
        <div style={{ flex: 1 }} />
        {progress !== null && (
          <div
            style={{
              width: 240,
              background: "#eee",
              borderRadius: 4,
              overflow: "hidden",
            }}
          >
            <div
              style={{
                width: `${progress}%`,
                height: 8,
                background: "#4caf50",
                transition: "width .12s linear",
              }}
            />
          </div>
        )}
      </div>

      {error && <div style={{ color: "red", marginBottom: 12 }}>{error}</div>}

      {/* Statistics display */}
      {finalModel && (
        <div
          style={{
            display: "flex",
            gap: "12px",
            marginBottom: "12px",
            padding: "8px 12px",
            backgroundColor: "#f8f9fa",
            borderRadius: "6px",
            fontSize: "14px",
            fontWeight: "500",
          }}
        >
          <span
            style={{
              backgroundColor: "#d4edda",
              color: "#155724",
              padding: "4px 8px",
              borderRadius: "4px",
            }}
          >
            {finalModel.stats.added} Added
          </span>
          <span
            style={{
              backgroundColor: "#f8d7da",
              color: "#721c24",
              padding: "4px 8px",
              borderRadius: "4px",
            }}
          >
            {finalModel.stats.removed} Removed
          </span>
          <span
            style={{
              backgroundColor: "#fff3cd",
              color: "#856404",
              padding: "4px 8px",
              borderRadius: "4px",
            }}
          >
            {finalModel.stats.modified} Modified
          </span>
          <span
            style={{
              backgroundColor: "#e2e3e5",
              color: "#495057",
              padding: "4px 8px",
              borderRadius: "4px",
            }}
          >
            {rows.filter((r) => r.kind === "context").length} Unchanged
          </span>
        </div>
      )}

      {/* View mode header */}
      <div
        style={{
          padding: "8px 12px",
          backgroundColor: "#f8f9fa",
          border: "1px solid #e0e0e0",
          borderBottom: "none",
          fontSize: "14px",
          fontWeight: "bold",
          color: "#495057",
        }}
      >
        {viewMode === "side-by-side" ? "Side-by-Side View" : "Inline View"}
        {viewMode === "side-by-side" && (
          <div
            style={{
              display: "flex",
              marginTop: "4px",
              fontSize: "12px",
              fontWeight: "normal",
              color: "#6c757d",
            }}
          >
            <div style={{ flex: 1 }}>Original (Left)</div>
            <div style={{ flex: 1 }}>Modified (Right)</div>
          </div>
        )}
      </div>

      <div style={{ height: 600, border: "1px solid #eee", borderTop: "none" }}>
        <AutoSizer>
          {({ height, width }) => (
            <List
              ref={listRef}
              width={width}
              height={height}
              deferredMeasurementCache={cacheRef.current}
              rowHeight={cacheRef.current.rowHeight}
              rowCount={displayRows.length}
              rowRenderer={
                viewMode === "side-by-side"
                  ? sideBySideRowRenderer
                  : inlineRowRenderer
              }
              overscanRowCount={10}
            />
          )}
        </AutoSizer>
      </div>
    </div>
  );
}

