import { useEffect, useRef, useState } from "react";
import { Paintbrush, Ship } from "lucide-react";
import { Color, SRGBColorSpace } from "three";
import { listAssetLiveries, previewAsset, type LiveryOption } from "../lib/commands";
import { createThumbnailStudio } from "../lib/livery-thumbnail";

const stock: LiveryOption = { id: "", name: "Default paint", colors: [] };

export function LiveryGallery({ id, value, onChange, thumbnailsReady }: {
  id: string;
  value: string;
  onChange: (id: string) => void;
  thumbnailsReady: boolean;
}) {
  const [liveries, setLiveries] = useState<LiveryOption[]>();
  const [error, setError] = useState("");
  const [images, setImages] = useState<Record<string, string>>({});
  const completedImages = useRef(new Set<string>());
  const pending = useRef(Promise.resolve());
  const strip = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      listAssetLiveries(id).then(
        (rows) => { if (active) setLiveries(rows.length ? [stock, ...rows] : []); },
        (reason) => { if (active) setError(String(reason)); },
      );
    }, 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [id]);

  useEffect(() => {
    const list = strip.current;
    if (!list || !liveries?.length || !thumbnailsReady) return;
    let active = true;
    let studio: ReturnType<typeof createThumbnailStudio> | undefined;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting || !(entry.target instanceof HTMLElement)) continue;
        observer.unobserve(entry.target);
        const paint = entry.target.dataset.paint!;
        pending.current = pending.current.then(async () => {
          if (!active || completedImages.current.has(paint)) return;
          try {
            studio ??= createThumbnailStudio();
            const bytes = await previewAsset({ kind: "entity", id }, false, { livery: paint || undefined }, "thumbnail");
            if (!active) return;
            const png = await studio.render(bytes);
            if (active && png) {
              completedImages.current.add(paint);
              setImages((current) => ({ ...current, [paint]: png }));
            }
          } catch {
            // The authored color chips and selector also work without WebGL thumbnails.
          }
        });
      }
    }, { root: list });
    for (const button of list.querySelectorAll("[data-paint]")) observer.observe(button);
    return () => {
      active = false;
      observer.disconnect();
      void pending.current.then(() => studio?.dispose());
    };
  }, [id, liveries, thumbnailsReady]);

  if (error) return <p role="status" title={error} className="border-t border-border px-4 py-2 text-sm text-danger">Paints unavailable</p>;
  if (liveries?.length === 0) return null;
  return (
    <section aria-label="Liveries" className="shrink-0 border-t border-border bg-bg-alt px-4 py-2.5">
      <div className="mb-2 flex items-center gap-2 text-sm">
        <Paintbrush size={15} className="text-primary" />
        <h3 className="font-semibold">Paints</h3>
        {liveries && <span className="truncate text-text-sub">{liveries.find((paint) => paint.id === value)?.name}</span>}
      </div>
      {liveries ? (
        <div ref={strip} className="flex gap-2 overflow-x-auto pb-1">
          {liveries.map((paint) => (
            <button type="button" key={paint.id} data-paint={paint.id} aria-pressed={value === paint.id}
              aria-label={paint.name} title={paint.name} onClick={() => onChange(paint.id)}
              className="w-32 shrink-0 cursor-pointer rounded-md border border-border bg-bg p-1 text-left hover:border-primary/60 aria-pressed:border-primary aria-pressed:bg-primary/10">
              <div className="relative flex h-12 items-center justify-center overflow-hidden rounded-sm bg-bg-deep">
                {images[paint.id] ? (
                  <img alt="" className="h-full w-full object-contain" src={images[paint.id]} />
                ) : <Ship size={22} className="text-text-dim" />}
                {paint.colors.length > 0 && (
                  <span className="absolute bottom-1 right-1 flex gap-0.5" aria-hidden="true">
                    {paint.colors.map((rgb, i) => <span key={i} className="h-2.5 w-2.5 rounded-full border border-white/25"
                      style={{ backgroundColor: new Color(...rgb).getStyle(SRGBColorSpace) }} />)}
                  </span>
                )}
              </div>
              <span className="block truncate px-1 py-0.5 text-xs">{paint.name.replace(/\s+Livery$/i, "")}</span>
            </button>
          ))}
        </div>
      ) : <p role="status" className="text-xs text-text-sub">Loading paints…</p>}
    </section>
  );
}
