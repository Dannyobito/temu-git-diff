"use client";

import React, { useEffect, useRef, useState } from "react";
import AutoSizer from "react-virtualized-auto-sizer";
import {
  List,
  CellMeasurer,
  CellMeasurerCache,
  ListRowRenderer,
} from "react-virtualized";
import { DiffModel } from "../../lib/diffEngine";
import { exportToMarkdown, exportToPDF } from "../../utils/export";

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
  // Remove RTF control words and braces, keep the text content
  let text = rtfContent
    .replace(/\\[a-zA-Z]+\d*\s?/g, "") // Remove control words
    .replace(/[{}]/g, "") // Remove braces
    .replace(/\\\\/g, "\\") // Handle escaped backslashes
    .replace(/\\'/g, "'") // Handle escaped quotes
    .trim();

  return text;
}

/* Simple flatten function for partial chunks (keeps minimal shape so we can render rows) */
function flattenChunksToRows(chunks: PartialChunk[]) {
  const rows: {
    text: string;
    kind: string;
    leftLineNumber?: number | null;
    rightLineNumber?: number | null;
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
      // we push left then right lines sequentially so they appear together
      for (const p of chunk.pairs) {
        rows.push({
          text: p.leftText,
          kind: "modified-left",
          leftLineNumber: p.leftLineNumber,
        });
        rows.push({
          text: p.rightText,
          kind: "modified-right",
          rightLineNumber: p.rightLineNumber,
        });
      }
    }
  });
  return rows;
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

  // Helper function for highlighting search terms
  const highlight = (t: string) => {
    if (!search) return t;
    const parts = String(t).split(
      new RegExp(`(${escapeRegExp(search)})`, "gi")
    );
    return parts.map((p, i) =>
      p.toLowerCase() === search.toLowerCase() ? (
        <mark key={i} style={{ backgroundColor: "#ffeb3b", padding: "2px" }}>
          {p}
        </mark>
      ) : (
        <span key={i}>{p}</span>
      )
    );
  };

  // Inline view row renderer
  const inlineRowRenderer: ListRowRenderer = ({
    key,
    index,
    style,
    parent,
  }) => {
    const r = rows[index];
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

    const textDecoration = kind.includes("removed") ? "line-through" : "none";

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
            {highlight(text)}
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
    const r = rows[index];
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

    // For side-by-side, we need to show both left and right content
    const leftText = kind.includes("added") ? "" : text;
    const rightText = kind.includes("removed") ? "" : text;
    const leftBg = kind.includes("removed")
      ? "#ffecec"
      : kind.includes("modified")
      ? "#fff7e6"
      : "transparent";
    const rightBg = kind.includes("added")
      ? "#e6ffed"
      : kind.includes("modified")
      ? "#fff7e6"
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
              {highlight(leftText)}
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
              {highlight(rightText)}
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
              rowCount={rows.length}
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

