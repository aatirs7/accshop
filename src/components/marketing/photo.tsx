import Image from "next/image";

/** Resized for the screen when it is kept on this site. An address from anywhere else is shown as it is. */
export function Photo({ src, alt, sizes, first, className }: { src: string; alt: string; sizes: string; first?: boolean; className?: string }) {
  if (!src.startsWith("/")) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src} alt={alt} loading={first ? "eager" : "lazy"} className={`absolute inset-0 h-full w-full ${className ?? ""}`} />;
  }
  return <Image src={src} alt={alt} fill sizes={sizes} preload={first} className={className} />;
}
