import { DiffModel } from "../lib/diffEngine";

export function exportToMarkdown(model: DiffModel): string {
  let markdown = "# Diff Report\n\n";

  // Add statistics
  markdown += `## Statistics\n`;
  markdown += `- **Added lines**: ${model.stats.added}\n`;
  markdown += `- **Removed lines**: ${model.stats.removed}\n`;
  markdown += `- **Modified pairs**: ${model.stats.modified}\n`;
  markdown += `- **Total chunks**: ${model.chunks.length}\n\n`;

  // Add diff content
  markdown += `## Changes\n\n`;
  markdown += "```diff\n";

  for (const chunk of model.chunks) {
    if (chunk.type === "unchanged") {
      for (const line of chunk.leftLines) {
        markdown += `  ${line.text}\n`;
      }
    } else if (chunk.type === "added") {
      for (const line of chunk.rightLines) {
        markdown += `+ ${line.text}\n`;
      }
    } else if (chunk.type === "removed") {
      for (const line of chunk.leftLines) {
        markdown += `- ${line.text}\n`;
      }
    } else if (chunk.type === "modified") {
      for (const pair of chunk.pairs) {
        markdown += `- ${pair.leftText}\n`;
        markdown += `+ ${pair.rightText}\n`;
      }
    }
  }

  markdown += "```\n";
  return markdown;
}

export function exportToPDF(model: DiffModel, _filename: string): void {
  // For now, we'll create a simple HTML version and let the browser handle PDF generation
  // In a real implementation, you might use libraries like jsPDF or puppeteer

  let html = `
<!DOCTYPE html>
<html>
<head>
    <title>Diff Report</title>
    <style>
        body { font-family: monospace; margin: 20px; }
        .stats { background: #f5f5f5; padding: 15px; border-radius: 5px; margin-bottom: 20px; }
        .diff-line { margin: 2px 0; padding: 2px 5px; }
        .added { background-color: #e6ffed; }
        .removed { background-color: #ffecec; }
        .modified { background-color: #fff7e6; }
        .unchanged { background-color: transparent; }
        pre { white-space: pre-wrap; margin: 0; }
    </style>
</head>
<body>
    <h1>Diff Report</h1>

    <div class="stats">
        <h2>Statistics</h2>
        <ul>
            <li><strong>Added lines:</strong> ${model.stats.added}</li>
            <li><strong>Removed lines:</strong> ${model.stats.removed}</li>
            <li><strong>Modified pairs:</strong> ${model.stats.modified}</li>
            <li><strong>Total chunks:</strong> ${model.chunks.length}</li>
        </ul>
    </div>

    <h2>Changes</h2>
    <div class="diff-content">
`;

  for (const chunk of model.chunks) {
    if (chunk.type === "unchanged") {
      for (const line of chunk.leftLines) {
        html += `<div class="diff-line unchanged"><pre>  ${escapeHtml(
          line.text
        )}</pre></div>\n`;
      }
    } else if (chunk.type === "added") {
      for (const line of chunk.rightLines) {
        html += `<div class="diff-line added"><pre>+ ${escapeHtml(
          line.text
        )}</pre></div>\n`;
      }
    } else if (chunk.type === "removed") {
      for (const line of chunk.leftLines) {
        html += `<div class="diff-line removed"><pre>- ${escapeHtml(
          line.text
        )}</pre></div>\n`;
      }
    } else if (chunk.type === "modified") {
      for (const pair of chunk.pairs) {
        html += `<div class="diff-line removed"><pre>- ${escapeHtml(
          pair.leftText
        )}</pre></div>\n`;
        html += `<div class="diff-line added"><pre>+ ${escapeHtml(
          pair.rightText
        )}</pre></div>\n`;
      }
    }
  }

  html += `
    </div>
</body>
</html>
`;

  // Create a new window with the HTML content for printing/PDF export
  const printWindow = window.open("", "_blank");
  if (printWindow) {
    printWindow.document.write(html);
    printWindow.document.close();
    printWindow.focus();

    // Trigger print dialog after content loads
    printWindow.onload = () => {
      printWindow.print();
    };
  }
}

function escapeHtml(text: string): string {
  const div = document.createElement("div");
  div.textContent = text;
  return div.innerHTML;
}
