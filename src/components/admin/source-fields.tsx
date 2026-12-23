"use client";

import { useId, useState } from "react";
import {
  CHANNELS,
  CHANNEL_LABEL,
  KNOWN_BY_LABEL,
  PLATFORMS,
  PLATFORM_LABEL,
  isTagChannel,
  type Channel,
  type KnownBy,
  type Platform,
  type SourceDraft,
  type TagOption,
} from "@/lib/sources/constants";
import { Label } from "@/components/ui/label";

const selectClass = "mt-1 h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm";
const START: SourceDraft = { channel: "unknown", platform: null, tag: null, knownBy: "unknown" };

/**
 * Where the sale came from, inside any admin form. Starts at Unknown. Pass
 * `source={null}` for a sale from before sources were recorded: it shows that
 * and sends nothing. Picking a link fills in the source and platform; changing
 * either of those clears the link.
 */
export function SourceFields({ source = START, tags }: { source?: SourceDraft | null; tags: TagOption[] }) {
  const uid = useId();
  const start = source ?? START;
  const [channel, setChannel] = useState<Channel>(start.channel);
  const [platform, setPlatform] = useState<Platform | "">(start.platform ?? "");
  const [tag, setTag] = useState(start.tag ?? "");
  const [how, setHow] = useState<KnownBy>(start.knownBy);

  if (source === null) {
    return <p className="text-sm text-muted-foreground">Where it came from: not recorded. This sale is from before sources were kept.</p>;
  }

  const same = (c: Channel, p: string, t: string) => c === start.channel && p === (start.platform ?? "") && t === (start.tag ?? "");
  // How it is known goes with the source it was said about.
  const apply = (c: Channel, p: Platform | "", t: string) => {
    setChannel(c);
    setPlatform(p);
    setTag(t);
    if (same(c, p, t)) setHow(start.knownBy);
    else if (how !== "buyer_said") setHow("owner_chose");
  };
  const recorded = same(channel, platform, tag) && (start.knownBy === "tracked_link" || start.knownBy === "shop_record") ? start.knownBy : null;
  const links = tags.filter((t) => t.active || t.tag === start.tag);

  return (
    <fieldset className="grid gap-4 text-left sm:grid-cols-2">
      <legend className="sr-only">Where the sale came from</legend>
      <div>
        <Label className="text-xs" htmlFor={`${uid}-channel`}>Where it came from</Label>
        <select
          id={`${uid}-channel`}
          name="sourceChannel"
          value={channel}
          onChange={(e) => {
            const c = e.target.value as Channel;
            // The platform was about the old source, so it starts over too.
            apply(c, c === start.channel ? (start.platform ?? "") : c === "website" ? "website" : "", c === start.channel ? (start.tag ?? "") : "");
          }}
          className={selectClass}
        >
          {/* Unknown first: it is the honest starting point. */}
          {[CHANNELS[CHANNELS.length - 1], ...CHANNELS.slice(0, -1)].map((c) => (
            <option key={c} value={c}>{CHANNEL_LABEL[c]}</option>
          ))}
        </select>
      </div>
      {channel !== "unknown" && (
        <>
          <div>
            <Label className="text-xs" htmlFor={`${uid}-platform`}>Platform (optional)</Label>
            <select
              id={`${uid}-platform`}
              name="sourcePlatform"
              value={platform}
              onChange={(e) => apply(channel, e.target.value as Platform | "", "")}
              className={selectClass}
            >
              <option value="">Not known</option>
              {PLATFORMS.map((p) => (
                <option key={p} value={p}>{PLATFORM_LABEL[p]}</option>
              ))}
            </select>
          </div>
          {(links.length > 0 && (isTagChannel(channel) || tag)) && (
            <div>
              <Label className="text-xs" htmlFor={`${uid}-tag`}>Which one (optional)</Label>
              <select
                id={`${uid}-tag`}
                name="sourceTag"
                value={tag}
                onChange={(e) => {
                  const t = links.find((x) => x.tag === e.target.value);
                  if (t) apply(t.channel, t.platform ?? "", t.tag);
                  else apply(channel, platform, "");
                }}
                className={selectClass}
              >
                <option value="">Not picked</option>
                {links.map((t) => (
                  <option key={t.tag} value={t.tag}>{CHANNEL_LABEL[t.channel]}: {t.label}</option>
                ))}
              </select>
            </div>
          )}
          <div>
            <Label className="text-xs" htmlFor={`${uid}-how`}>How you know</Label>
            <select id={`${uid}-how`} name="sourceKnownBy" value={how} onChange={(e) => setHow(e.target.value as KnownBy)} className={selectClass}>
              {recorded && <option value={recorded}>{KNOWN_BY_LABEL[recorded]}</option>}
              <option value="owner_chose">I chose it</option>
              <option value="buyer_said">The buyer said so</option>
            </select>
          </div>
        </>
      )}
    </fieldset>
  );
}
