"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import type { ToolResult } from "@/lib/tools/context";
import type { PddImageRow } from "@/lib/pdd/images";

interface ImageSection {
  statusId: string;
  label: string;
  /** The section's paragraphs as the document will have them, shortened. */
  paragraphs: string[];
}

interface Placement {
  statusId: string;
  position: number | null;
  widthPct: number;
  caption: string;
}

type Result = Promise<ToolResult<{ imageId: string }>>;

const INPUT = "w-full rounded-md border border-line bg-white px-2 py-1 text-[12px]";
const WIDTHS = [100, 75, 50, 35];

// A server action takes 4 MB at most (next.config.ts); this leaves room for the rest of the request.
const MAX_UPLOAD_BYTES = 3_400_000;
const MAX_SIDE_PX = 2600;

/**
 * Makes any image the browser can open ready for Word: PNG or JPEG, upright, and small enough to upload. A PNG that
 * already fits is sent as it is. A JPEG is always redrawn, because Word ignores the rotation a phone stores in it.
 */
async function prepareImage(file: File): Promise<File> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode().catch(() => {
      throw new Error("This file cannot be opened as an image. Use PNG, JPG, WebP, GIF or SVG.");
    });
    const isSvg = file.type === "image/svg+xml";
    const width = img.naturalWidth || 1200;
    const height = img.naturalHeight || 800;
    const longest = Math.max(width, height);
    if (file.type === "image/png" && longest <= MAX_SIDE_PX && file.size <= MAX_UPLOAD_BYTES) return file;

    const name = file.name.replace(/\.[^.]+$/, "");
    // A drawing has no pixels of its own, so it is drawn at full size.
    let scale = isSvg ? MAX_SIDE_PX / longest : Math.min(1, MAX_SIDE_PX / longest);
    for (let attempt = 0; attempt < 4; attempt++, scale *= 0.75) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const g = canvas.getContext("2d");
      if (!g) break;
      g.fillStyle = "#ffffff";
      g.fillRect(0, 0, canvas.width, canvas.height);
      g.drawImage(img, 0, 0, canvas.width, canvas.height);
      const types = file.type === "image/jpeg" ? ["image/jpeg"] : ["image/png", "image/jpeg"];
      for (const type of types) {
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.92));
        if (blob && blob.size <= MAX_UPLOAD_BYTES) {
          return new File([blob], `${name}.${type === "image/png" ? "png" : "jpg"}`, { type });
        }
      }
    }
    throw new Error("The image is too large to upload.");
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Images in the PDD: add a file, choose its section and place, and it appears there in the exported document. */
export function PddImagesPanel({
  projectId,
  images,
  sections,
  addAction,
  updateAction,
  deleteAction,
}: {
  projectId: string;
  images: PddImageRow[];
  sections: ImageSection[];
  addAction: (form: FormData) => Result;
  updateAction: (input: Placement & { projectId: string; imageId: string }) => Result;
  deleteAction: (input: { projectId: string; imageId: string }) => Result;
}) {
  const [adding, setAdding] = useState(false);

  return (
    <div className="mb-4 rounded-xl border border-line bg-white p-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-[13px] font-bold text-pine-700">Images in the PDD</h3>
          <p className="mt-1 text-[11.5px] text-faint">
            Add a map, diagram or photo and choose where it goes. It appears there in the downloaded PDD and, after
            the next update, in the PDD Google Doc.
          </p>
        </div>
        {!adding && (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="shrink-0 rounded-lg bg-pine-600 px-3 py-1.5 text-[12.5px] font-semibold text-white transition-colors hover:bg-pine-700"
          >
            Add image
          </button>
        )}
      </div>

      {adding && (
        <AddImage projectId={projectId} sections={sections} action={addAction} onClose={() => setAdding(false)} />
      )}

      {images.length > 0 && (
        <ul className="mt-3 space-y-2">
          {images.map((image) => (
            <ImageItem
              key={image.imageId}
              projectId={projectId}
              image={image}
              sections={sections}
              updateAction={updateAction}
              deleteAction={deleteAction}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function PlacementFields({
  value,
  sections,
  onChange,
  onCaptionBlur,
}: {
  value: Placement;
  sections: ImageSection[];
  onChange: (next: Placement, field: "placement" | "caption") => void;
  onCaptionBlur?: () => void;
}) {
  const paragraphs = sections.find((s) => s.statusId === value.statusId)?.paragraphs ?? [];
  // A redraft can leave the section with fewer paragraphs; the document then puts the image at the end.
  const place = value.position === null || value.position > paragraphs.length ? "end" : String(value.position);

  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
      <label className="block text-[10.5px] text-faint">
        Section
        <select
          value={value.statusId}
          onChange={(e) => onChange({ ...value, statusId: e.target.value, position: null }, "placement")}
          className={INPUT}
        >
          {!value.statusId && <option value="">Choose a section</option>}
          {sections.map((s) => (
            <option key={s.statusId} value={s.statusId}>
              {s.label}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-[10.5px] text-faint">
        Place in the section
        <select
          value={place}
          onChange={(e) =>
            onChange({ ...value, position: e.target.value === "end" ? null : Number(e.target.value) }, "placement")
          }
          className={INPUT}
        >
          <option value="0">Right under the heading</option>
          {paragraphs.map((text, i) => (
            <option key={i} value={i + 1}>
              After paragraph {i + 1}: {text}
            </option>
          ))}
          <option value="end">End of the section</option>
        </select>
      </label>
      <label className="block text-[10.5px] text-faint">
        Caption (numbered automatically, optional)
        <input
          type="text"
          value={value.caption}
          maxLength={500}
          onChange={(e) => onChange({ ...value, caption: e.target.value }, "caption")}
          onBlur={onCaptionBlur}
          className={INPUT}
        />
      </label>
      <label className="block text-[10.5px] text-faint">
        Width
        <select
          value={value.widthPct}
          onChange={(e) => onChange({ ...value, widthPct: Number(e.target.value) }, "placement")}
          className={INPUT}
        >
          {WIDTHS.map((w) => (
            <option key={w} value={w}>
              {w === 100 ? "Full text width" : `${w}% of the text width`}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

function AddImage({
  projectId,
  sections,
  action,
  onClose,
}: {
  projectId: string;
  sections: ImageSection[];
  action: (form: FormData) => Result;
  onClose: () => void;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [placement, setPlacement] = useState<Placement>({ statusId: "", position: null, widthPct: 100, caption: "" });

  useEffect(() => () => void (preview && URL.revokeObjectURL(preview)), [preview]);

  async function choose(chosen: File | undefined) {
    setError(null);
    setFile(null);
    setPreview(null);
    if (!chosen) return;
    try {
      const ready = await prepareImage(chosen);
      setFile(ready);
      setPreview(URL.createObjectURL(ready));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  function add() {
    if (!file || !placement.statusId) return;
    start(async () => {
      const form = new FormData();
      form.set("projectId", projectId);
      form.set("statusId", placement.statusId);
      if (placement.position !== null) form.set("position", String(placement.position));
      form.set("widthPct", String(placement.widthPct));
      form.set("caption", placement.caption);
      form.set("file", file);
      try {
        const res = await action(form);
        if (!res.ok) return setError(res.error);
        router.refresh();
        onClose();
      } catch {
        setError("The image was not saved. Check the connection and try again.");
      }
    });
  }

  return (
    <div className="mt-3 space-y-2 rounded-lg border border-line bg-cream/40 p-3">
      <input
        type="file"
        aria-label="Image file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
        onChange={(e) => void choose(e.target.files?.[0])}
        className="block w-full text-[12px]"
      />
      {/* eslint-disable-next-line @next/next/no-img-element -- a local preview, nothing to optimise */}
      {preview && <img src={preview} alt="Preview" className="max-h-56 rounded-md border border-line bg-white" />}
      <PlacementFields value={placement} sections={sections} onChange={setPlacement} />
      {error && <p className="text-[12px] text-danger">{error}</p>}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={add}
          disabled={pending || !file || !placement.statusId}
          className="rounded-lg bg-pine-600 px-3 py-1.5 text-[12.5px] font-semibold text-white transition-colors hover:bg-pine-700 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {pending ? "Saving…" : "Add to the PDD"}
        </button>
        <button
          type="button"
          onClick={onClose}
          disabled={pending}
          className="rounded-lg border border-line bg-white px-3 py-1.5 text-[12.5px] font-semibold text-muted hover:bg-cream"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

function ImageItem({
  projectId,
  image,
  sections,
  updateAction,
  deleteAction,
}: {
  projectId: string;
  image: PddImageRow;
  sections: ImageSection[];
  updateAction: (input: Placement & { projectId: string; imageId: string }) => Result;
  deleteAction: (input: { projectId: string; imageId: string }) => Result;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [value, setValue] = useState<Placement>({
    statusId: image.statusId,
    position: image.position,
    widthPct: image.widthPct,
    caption: image.caption,
  });

  function run(call: () => Result) {
    start(async () => {
      try {
        const res = await call();
        setError(res.ok ? null : res.error);
        if (res.ok) router.refresh();
      } catch {
        setError("The change was not saved. Check the connection and try again.");
      }
    });
  }
  const save = (next: Placement) => run(() => updateAction({ projectId, imageId: image.imageId, ...next }));

  return (
    <li className="flex flex-col gap-3 rounded-lg border border-line p-3 sm:flex-row">
      {/* eslint-disable-next-line @next/next/no-img-element -- served by a signed-in route, not a public file */}
      <img
        src={`/api/pdd/${encodeURIComponent(projectId)}/images/${image.imageId}`}
        alt={image.caption || image.fileName}
        className="h-28 w-40 shrink-0 rounded-md border border-line bg-white object-contain"
      />
      <div className="min-w-0 flex-1">
        <PlacementFields
          value={value}
          sections={sections}
          onChange={(next, field) => {
            setValue(next);
            if (field === "placement") save(next);
          }}
          onCaptionBlur={() => {
            if (value.caption.trim() !== image.caption) save(value);
          }}
        />
        <div className="mt-2 flex items-center gap-3 text-[11px] text-faint">
          <span className="truncate">{image.fileName}</span>
          {pending && <span>saving…</span>}
          {error && <span className="text-danger">{error}</span>}
          <button
            type="button"
            disabled={pending}
            onClick={() => {
              if (window.confirm(`Remove "${image.caption || image.fileName}" from the PDD? This cannot be undone.`)) {
                run(() => deleteAction({ projectId, imageId: image.imageId }));
              }
            }}
            className="ml-auto shrink-0 font-semibold text-muted hover:text-danger"
          >
            Remove
          </button>
        </div>
      </div>
    </li>
  );
}
