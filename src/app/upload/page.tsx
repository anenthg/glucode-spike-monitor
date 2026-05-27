"use client";

import { useState } from "react";
import {
  parseGlucoseCsv,
  type ParseResult,
} from "@/lib/csv-parser";
import {
  insertReadings,
  type InsertProgress,
  type InsertSummary,
} from "@/lib/db";
import { browserTz } from "@/lib/tz";

export default function UploadPage() {
  // Defaults match the real CGM export format observed on 2026-05-27:
  // header is `"Reading Time","Reading value"`, timestamps are naive local
  // time (no offset), values are bare integers. Change here if your CGM
  // emits a different schema.
  const [tsColumn, setTsColumn] = useState("Reading Time");
  const [glucoseColumn, setGlucoseColumn] = useState("Reading value");
  const [sourceTz, setSourceTz] = useState(browserTz());
  const [parseResult, setParseResult] = useState<ParseResult | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [progress, setProgress] = useState<InsertProgress | null>(null);
  const [summary, setSummary] = useState<InsertSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleFile(file: File) {
    setError(null);
    setSummary(null);
    setProgress(null);
    setFileName(file.name);
    try {
      const text = await file.text();
      const result = parseGlucoseCsv(text, {
        tsColumn,
        glucoseColumn,
        sourceTz,
      });
      setParseResult(result);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function handleConfirm() {
    if (!parseResult || !fileName) return;
    setBusy(true);
    setError(null);
    try {
      const result = await insertReadings(
        parseResult.rows,
        fileName,
        setProgress,
      );
      setSummary(result);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setParseResult(null);
    setFileName(null);
    setProgress(null);
    setSummary(null);
    setError(null);
  }

  return (
    <main className="p-4 max-w-md mx-auto font-mono">
      <h1 className="text-xl mb-4">Upload CSV</h1>

      <div className="space-y-3 mb-4">
        <label className="block">
          <span className="text-xs text-neutral-500">Timestamp column</span>
          <input
            value={tsColumn}
            onChange={(e) => setTsColumn(e.target.value)}
            className="w-full mt-1 px-3 py-2 bg-neutral-900 border border-neutral-800 rounded text-sm"
          />
        </label>
        <label className="block">
          <span className="text-xs text-neutral-500">Glucose column</span>
          <input
            value={glucoseColumn}
            onChange={(e) => setGlucoseColumn(e.target.value)}
            className="w-full mt-1 px-3 py-2 bg-neutral-900 border border-neutral-800 rounded text-sm"
          />
        </label>
        <label className="block">
          <span className="text-xs text-neutral-500">
            Source TZ (IANA, e.g. Asia/Kolkata) — only used when CSV timestamps
            lack an offset
          </span>
          <input
            value={sourceTz}
            onChange={(e) => setSourceTz(e.target.value)}
            className="w-full mt-1 px-3 py-2 bg-neutral-900 border border-neutral-800 rounded text-sm"
          />
        </label>
      </div>

      {!parseResult && (
        <label className="block border-2 border-dashed border-neutral-700 rounded p-8 text-center cursor-pointer hover:border-neutral-500">
          <input
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleFile(f);
            }}
          />
          <p className="text-sm text-neutral-400">Tap to select a CSV file</p>
        </label>
      )}

      {parseResult && !summary && (
        <div className="space-y-3">
          <div className="bg-neutral-900 border border-neutral-800 rounded p-3 text-sm">
            <p>
              <span className="text-neutral-500">File:</span> {fileName}
            </p>
            <p>
              <span className="text-neutral-500">Parsed:</span>{" "}
              {parseResult.rows.length} rows
            </p>
            {parseResult.skipped > 0 && (
              <p className="text-amber-400">
                Skipped {parseResult.skipped} malformed rows
              </p>
            )}
            {parseResult.errors.length > 0 && (
              <p className="text-red-400">
                {parseResult.errors.join(", ")}
              </p>
            )}
          </div>
          <button
            onClick={handleConfirm}
            disabled={busy || parseResult.rows.length === 0}
            className="w-full py-3 rounded bg-white text-black font-semibold disabled:bg-neutral-800 disabled:text-neutral-500"
          >
            {busy
              ? progress
                ? `Inserting batch ${progress.batchIndex + 1} of ${progress.batchCount}...`
                : "Inserting..."
              : "Confirm and insert"}
          </button>
          <button
            onClick={reset}
            disabled={busy}
            className="w-full py-2 text-sm text-neutral-500"
          >
            Cancel
          </button>
        </div>
      )}

      {summary && (
        <div className="space-y-3">
          <div className="bg-neutral-900 border border-neutral-800 rounded p-3 text-sm">
            <p>
              Imported{" "}
              <span className="text-green-400 font-semibold">
                {summary.inserted}
              </span>{" "}
              new rows, skipped{" "}
              <span className="text-neutral-400">{summary.skipped}</span>{" "}
              existing.
            </p>
          </div>
          <button
            onClick={reset}
            className="w-full py-3 rounded bg-neutral-800 text-sm"
          >
            Upload another
          </button>
        </div>
      )}

      {error && (
        <p className="mt-3 text-sm text-red-400">Error: {error}</p>
      )}
    </main>
  );
}
