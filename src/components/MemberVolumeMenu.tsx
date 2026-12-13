"use client";

import { useState } from "react";
import { Track } from "livekit-client";
import { Monitor, Volume2 } from "lucide-react";
import { ContextMenuPortal } from "@/components/ContextMenuPortal";
import { MAX_VOLUME, saveVolume, useSavedVolume, type VolumeSource } from "@/lib/volumes";
import type { Member } from "@/components/LobbyProvider";

/**
 * Botão direito numa pessoa da lista de membros (ou embaixo do canal de voz):
 * volume da voz e, se ela estiver transmitindo, da tela. Mesmo volume salvo
 * do tile da call (lib/volumes.ts), então os dois ficam sincronizados.
 */
export function useMemberVolumeMenu(member: Member) {
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);

  const onContextMenu = (e: React.MouseEvent) => {
    if (member.isLocal) return;
    e.preventDefault();
    e.stopPropagation();
    setPos({ x: e.clientX, y: e.clientY });
  };

  const menu = pos ? (
    <ContextMenuPortal x={pos.x} y={pos.y} onClose={() => setPos(null)}>
      <div className="w-64 p-2" onClick={(e) => e.stopPropagation()}>
        <p className="mb-2 truncate px-0.5 text-xs font-bold text-foreground">{member.name}</p>
        <VolumeRow identity={member.identity} source={Track.Source.Microphone} label="Volume da voz" />
        {member.sharing && (
          <VolumeRow
            identity={member.identity}
            source={Track.Source.ScreenShareAudio}
            label="Volume da transmissão"
          />
        )}
      </div>
    </ContextMenuPortal>
  ) : null;

  return { onContextMenu, menu };
}

function VolumeRow({ identity, source, label }: { identity: string; source: VolumeSource; label: string }) {
  const volume = useSavedVolume(identity, source);
  const Icon = source === Track.Source.ScreenShareAudio ? Monitor : Volume2;
  return (
    <div className="mb-1.5 last:mb-0">
      <p className="mb-1 text-[11px] font-semibold text-muted">{label}</p>
      <div className="flex items-center gap-2">
        <Icon className="h-4 w-4 shrink-0 text-muted" />
        <input
          type="range"
          min={0}
          max={MAX_VOLUME}
          step={0.05}
          value={volume}
          onChange={(e) => saveVolume(identity, source, Number(e.target.value))}
          aria-label={label}
          className="w-full accent-primary"
        />
        <span className="w-9 shrink-0 text-right text-xs tabular-nums text-muted">
          {Math.round(volume * 100)}%
        </span>
      </div>
    </div>
  );
}
