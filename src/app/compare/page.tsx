"use client";
import React from "react";
import dynamic from "next/dynamic";

// Client wrapper (dynamically imported because it uses browser APIs)
const DiffAppClient = dynamic(
  () => import("../../components/client/DiffAppClient"),
  {
    ssr: false,
  }
);

export default function Page() {
  return (
    <main style={{ padding: 24, fontFamily: "Inter, system-ui, sans-serif" }}>
      <h1 style={{ fontSize: 20, marginBottom: 12 }}>
        Diff Viewer — Compare two files
      </h1>
      <DiffAppClient />
    </main>
  );
}
