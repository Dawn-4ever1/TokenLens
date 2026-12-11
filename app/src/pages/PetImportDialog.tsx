import { useNotice } from "../i18n/react";
import { petImportDialogText } from "../i18n/zh-CN/petImportDialog";
import { Copy, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button, Card, Dialog } from "@/components/ui";
import { copyText } from "@/lib/clipboard";
import type { PetSettings } from "@/lib/types";
import { importPetArchive, petImportError, previewPetArchive } from "@/lib/petImport";
import type { ImportedPack, ImportPreview } from "@/pet/imported";

export function PetImportDialog({
  onClose,
  onImported,
}: {
  onClose: () => void;
  onImported: (pack: ImportedPack, settings: PetSettings) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [selection, setSelection] = useState<{ file: File; preview: ImportPreview } | null>(null);
  const preview = selection?.preview;
  const [busy, setBusy] = useState<"preview" | "import" | null>(null);
  const [error, setError] = useNotice("");
  const [copyStatus, setCopyStatus] = useNotice("");
  const [waveFrame, setWaveFrame] = useState(0);
  const [waving, setWaving] = useState(false);

  useEffect(() => {
    if (!preview || !waving) return;
    const timer = window.setTimeout(() => {
      if (waveFrame + 1 < preview.waveUrls.length) setWaveFrame(waveFrame + 1);
      else {
        setWaveFrame(0);
        setWaving(false);
      }
    }, 111);
    return () => window.clearTimeout(timer);
  }, [preview, waveFrame, waving]);

  async function select(file: File) {
    setBusy("preview");
    setError("");
    setSelection(null);
    setWaveFrame(0);
    setWaving(false);
    try {
      setSelection({ file, preview: await previewPetArchive(file) });
    } catch (reason) {
      setError(() => petImportError(reason));
    } finally {
      setBusy(null);
    }
  }

  async function confirm() {
    if (!selection) return;
    setBusy("import");
    setError("");
    try {
      const settings = await importPetArchive(selection.file, selection.preview.pack.key);
      onImported(selection.preview.pack, settings);
    } catch (reason) {
      setError(() => petImportError(reason));
      setBusy(null);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title={petImportDialogText().importZip}>
      <p className="text-xs leading-5 text-ink-2">{petImportDialogText().introduction}</p>
      <input
        ref={input}
        type="file"
        accept=".zip,application/zip"
        aria-label={petImportDialogText().fileLabel}
        className="hidden"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file && !busy) void select(file);
        }}
      />
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={Boolean(busy)} onClick={() => input.current?.click()}>
          <Upload className="h-3.5 w-3.5" aria-hidden />{busy === "preview" ? petImportDialogText().validating : preview ? petImportDialogText().chooseAgain : petImportDialogText().chooseZip}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => {
          void copyText(petImportDialogText().prompt).then(() => setCopyStatus(() => petImportDialogText().copied), () => setCopyStatus(() => petImportDialogText().copyFailed));
        }}>
          <Copy className="h-3.5 w-3.5" aria-hidden />{petImportDialogText().copyPrompt}</Button>
        <span role="status" className="text-xs text-ink-3">{copyStatus}</span>
      </div>
      {error && <p role="alert" className="mt-3 text-xs leading-5 text-bad">{error}</p>}
      {preview && (
        <Card className="mt-4" bodyClassName="space-y-2">
          <dl className="max-h-[24vh] space-y-1 overflow-auto text-xs">
            <dt className="text-ink-3">{petImportDialogText().name}</dt>
            <dd data-testid="import-pet-title" className="min-h-4 whitespace-pre-wrap break-words text-ink">{preview.pack.displayName}</dd>
            <dt className="text-ink-3">{petImportDialogText().description}</dt>
            <dd data-testid="import-pet-description" className="min-h-4 whitespace-pre-wrap break-words text-ink">{preview.pack.description}</dd>
          </dl>
          <div className="grid grid-cols-2 gap-2 text-center text-xs text-ink-2">
            <div className="rounded-[var(--radius-control)] bg-surface-2 px-2 py-1">
              <img src={preview.pack.thumbnailUrl} width={72} height={78} alt="" className="mx-auto h-14 w-auto" />
              <span>{petImportDialogText().idle}</span>
            </div>
            <button
              type="button"
              className="rounded-[var(--radius-control)] bg-surface-2 px-2 py-1 hover:text-primary"
              onClick={() => {
                setWaveFrame(0);
                setWaving(!window.matchMedia("(prefers-reduced-motion: reduce)").matches);
              }}
            >
              <img src={preview.waveUrls[waveFrame]} width={72} height={78} alt="" className="mx-auto h-14 w-auto" />
              <span>{petImportDialogText().playWave}</span>
            </button>
          </div>
        </Card>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={onClose} disabled={Boolean(busy)}>{petImportDialogText().cancel}</Button>
        <Button variant="primary" disabled={!preview || Boolean(busy)} onClick={() => void confirm()}>
          {busy === "import" ? petImportDialogText().importing : petImportDialogText().confirm}
        </Button>
      </div>
    </Dialog>
  );
}
