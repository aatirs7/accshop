"use client";

import { useState } from "react";
import { Photo } from "@/components/marketing/photo";

export interface GalleryImage {
  id: string;
  url: string;
}

export function ProductGallery({
  images,
  tierLabel,
  alt,
}: {
  images: GalleryImage[];
  tierLabel: string;
  alt: string;
}) {
  const [active, setActive] = useState(0);

  if (images.length === 0) {
    return (
      <div className="bg-atmosphere mx-auto flex aspect-[4/3] w-full max-w-lg items-center justify-center rounded-2xl border border-border/60">
        <div className="text-center">
          <span className="font-display text-6xl text-brand-gold/40">
            {tierLabel}
          </span>
          <p className="mt-2 text-xs uppercase tracking-wider text-muted-foreground">
            follower account
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-lg">
      <div className="relative aspect-[6/7] w-full overflow-hidden rounded-2xl border border-border/60 bg-brand-raised">
        <Photo key={images[active].id} src={images[active].url} alt={alt} first sizes="(min-width: 640px) 512px, 100vw" className="object-cover" />
      </div>
      {images.length > 1 && (
        <div className="mt-3 flex gap-3 overflow-x-auto pb-1">
          {images.map((img, i) => (
            <button
              key={img.id}
              type="button"
              aria-label={`Show photo ${i + 1} of ${images.length}`}
              aria-pressed={i === active}
              onClick={() => setActive(i)}
              className={`relative h-16 w-16 shrink-0 overflow-hidden rounded-lg border-2 transition-colors ${
                i === active ? "border-brand-gold" : "border-border/60"
              }`}
            >
              <Photo src={img.url} alt="" sizes="64px" className="object-cover" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
