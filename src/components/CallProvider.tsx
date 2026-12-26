"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import dynamic from "next/dynamic";
import { ConnectionState, DisconnectReason, type Room } from "livekit-client";
import {
  applyVideoQualityLive,
  buildRoomOptions,
  loadVideoQuality,
  saveVideoQuality,
  type VideoQuality,
} from "@/lib/callQuality";
import {
  loadDevicePreferences,
  DEVICE_PREFS_KEY,
  type DeviceKind,
  type DevicePreferences,
} from "@/lib/devicePreferences";
import { getIdentity, loadDisplayName } from "@/lib/identity";
import { handlePasswordRejection, passwordHeaders } from "@/lib/serverPassword";

export type { DeviceKind, DevicePreferences };

// The actual `@livekit/components-react` tree (+ its CSS + livekit-client's
// heavier runtime pieces) only loads once someone actually joins a call,
// instead of every visitor paying for that bundle on first load of
// the app. See CallLiveKitSession.tsx.
const CallLiveKitSession = dynamic(
  () => import("@/components/CallLiveKitSession"),
  {
    ssr: false,
  },
);

type ActiveCall = { roomId: string; roomName: string; href: string };

type CallContextValue = {
  activeCall: ActiveCall | null;
  connected: boolean;
  error: string | null;
  micEnabled: boolean;
  deafened: boolean;
  /** Muted by a moderator (MUTE_MEMBERS), not by the user's own choice. */
  forceMuted: boolean;
  /** Deafened by a moderator (DEAFEN_MEMBERS), not by the user's own choice. */
  forceDeafened: boolean;
  joinCall: (
    roomId: string,
    roomName: string,
    href: string,
    options?: { camera?: boolean },
  ) => void;
  leaveCall: () => void;
  /** Caiu a conexão sem querer e o app está entrando de novo sozinho. */
  reconnecting: boolean;
  toggleMic: () => void;
  toggleDeafen: () => void;
  /** Teste de microfone (Configurações): `true` muta o mic e o som da call
   * guardando como estava; `false` devolve como estava, se ninguém mexeu. */
  muteForMicTest: (on: boolean) => void;
  devicePreferences: DevicePreferences;
  /** Persists the choice and, if a call is active, hot-swaps the live track. */
  setDevicePreference: (kind: DeviceKind, deviceId: string) => void;
  videoQuality: VideoQuality;
  /** Persists the choice and, if a call is active, applies it live (see
   * `applyVideoQualityLive` -- renegotiates bitrate/audio in place, only
   * restarts the camera capture itself, never the room connection). */
  setVideoQuality: (quality: VideoQuality) => void;
};

const CallContext = createContext<CallContextValue | null>(null);

export function useCall() {
  const ctx = useContext(CallContext);
  if (!ctx) throw new Error("useCall must be used inside CallProvider");
  return ctx;
}

export function CallProvider({ children }: { children: React.ReactNode }) {
  const [activeCall, setActiveCall] = useState<ActiveCall | null>(null);
  const [camOnJoin, setCamOnJoin] = useState(false);
  const [tokenInfo, setTokenInfo] = useState<{
    roomId: string;
    token: string;
    serverUrl: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [micEnabled, setMicEnabled] = useState(true);
  const [deafened, setDeafened] = useState(false);
  const [forceMuted, setForceMuted] = useState(false);
  const [forceDeafened, setForceDeafened] = useState(false);
  const [devicePreferences, setDevicePreferences] = useState<DevicePreferences>(
    loadDevicePreferences,
  );
  const [videoQuality, setVideoQualityState] =
    useState<VideoQuality>(loadVideoQuality);
  const roomRef = useRef<Room | null>(null);
  const activeCallRef = useRef<ActiveCall | null>(null);
  useEffect(() => {
    activeCallRef.current = activeCall;
  }, [activeCall]);
  const devicePreferencesRef = useRef<DevicePreferences>(devicePreferences);
  useEffect(() => {
    devicePreferencesRef.current = devicePreferences;
  }, [devicePreferences]);

  const setDevicePreference = useCallback(
    (kind: DeviceKind, deviceId: string) => {
      setDevicePreferences((prev) => {
        const next = { ...prev, [kind]: deviceId };
        localStorage.setItem(DEVICE_PREFS_KEY, JSON.stringify(next));
        return next;
      });
      // "Padrão do sistema" é "" na preferência. Pro mic/câmera o LiveKit
      // pede o aparelho com `exact`, e `exact: ""` não acha nada (o mic
      // morria ao voltar pro padrão no meio da call): mic vai pro "default"
      // e câmera sem `exact` (qualquer uma).
      const room = roomRef.current;
      if (!room) return;
      const toDefault = !deviceId && kind !== "audiooutput";
      const target = toDefault && kind === "audioinput" ? "default" : deviceId;
      room.switchActiveDevice(kind, target, !(toDefault && kind === "videoinput")).catch(() => {});
    },
    [],
  );

  const setVideoQuality = useCallback((quality: VideoQuality) => {
    setVideoQualityState(quality);
    saveVideoQuality(quality);
    const room = roomRef.current;
    if (room && room.state === ConnectionState.Connected) {
      applyVideoQualityLive(room, quality, devicePreferencesRef.current).catch(
        () => {},
      );
    }
  }, []);

  const roomOptions = useMemo(
    () => buildRoomOptions(videoQuality),
    [videoQuality],
  );

  const toggleMic = useCallback(() => {
    // A moderator mute can only be lifted by the moderator (or by leaving and
    // rejoining the call) — mirrors how a real Discord server mute works.
    setMicEnabled((prev) => {
      if (forceMuted) return prev;
      const next = !prev;
      if (next) setDeafened(false);
      return next;
    });
  }, [forceMuted]);

  const toggleDeafen = useCallback(() => {
    // Same idea as forceMuted: a moderator deafen can only be lifted by the
    // moderator (or by leaving and rejoining the call).
    setDeafened((prev) => {
      if (forceDeafened) return prev;
      const next = !prev;
      setMicEnabled(!next);
      return next;
    });
  }, [forceDeafened]);

  // Teste de microfone: muta mic + som da call enquanto a pessoa se escuta e
  // depois volta exatamente como estava (quem já estava mutado continua).
  // Se a pessoa mexeu no mute durante o teste, respeita o que ela escolheu.
  const micEnabledRef = useRef(micEnabled);
  const deafenedRef = useRef(deafened);
  useEffect(() => {
    micEnabledRef.current = micEnabled;
    deafenedRef.current = deafened;
  }, [micEnabled, deafened]);
  const micTestPrevRef = useRef<{ mic: boolean; deaf: boolean } | null>(null);
  const muteForMicTest = useCallback((on: boolean) => {
    if (on) {
      if (micTestPrevRef.current) return;
      micTestPrevRef.current = { mic: micEnabledRef.current, deaf: deafenedRef.current };
      setMicEnabled(false);
      setDeafened(true);
      return;
    }
    const prev = micTestPrevRef.current;
    micTestPrevRef.current = null;
    if (!prev) return;
    if (!micEnabledRef.current && deafenedRef.current) {
      setMicEnabled(prev.mic);
      setDeafened(prev.deaf);
    }
  }, []);

  // Tracks the most recently requested room so a slow/stale token fetch
  // (e.g. from a move that's since been followed by another) can't clobber
  // a newer one landing first.
  const joinRequestRef = useRef(0);

  const joinCall = useCallback(
    async (
      roomId: string,
      roomName: string,
      href: string,
      options?: { camera?: boolean },
    ) => {
      // Clicking the voice channel you're already in shouldn't tear the
      // connection down and rebuild it -- Discord just brings the view back
      // into focus.
      if (activeCallRef.current?.roomId === roomId) return;

      setError(null);
      setCamOnJoin(Boolean(options?.camera));
      const requestId = ++joinRequestRef.current;

      try {
        const res = await fetch("/api/livekit/token", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...passwordHeaders() },
          body: JSON.stringify({
            roomId,
            name: loadDisplayName(),
            identity: getIdentity(),
          }),
        });
        const data = await res.json().catch(() => ({}));
        handlePasswordRejection(res, data);
        if (!res.ok) throw new Error(data.error ?? "Falha ao entrar na call");
        if (joinRequestRef.current !== requestId) return; // superseded

        // Room.connect() is a no-op while already Connected -- it just logs
        // "already connected to room X" and resolves without switching. So
        // simply changing the `token`/`serverUrl` props on the persisting
        // LiveKitRoom (see the note below on why we keep it mounted) is not
        // enough on its own: the client silently stays in the OLD room even
        // though our own UI has already moved on, which is exactly the
        // "still shows me in the old call" bug this once caused. Has to be
        // disconnected explicitly first so the room is back in a state
        // where connect() will actually do something.
        if (
          roomRef.current &&
          roomRef.current.state === ConnectionState.Connected
        ) {
          await roomRef.current.disconnect();
        }
        if (joinRequestRef.current !== requestId) return; // superseded meanwhile

        // Setting both together in the same tick means `connected` (derived
        // from activeCall+tokenInfo agreeing) never dips to false in
        // between -- LiveKitRoom stays mounted across the switch and just
        // reconnects to the new room/token instead of fully unmounting and
        // rebuilding the whole peer connection from scratch, which is what
        // made moving between channels feel like a multi-second dropout.
        setTokenInfo({ roomId, token: data.token, serverUrl: data.url });
        setActiveCall({ roomId, roomName, href });
      } catch (err) {
        if (joinRequestRef.current === requestId) {
          setError(
            err instanceof Error ? err.message : "Falha ao entrar na call",
          );
        }
      }
    },
    [],
  );

  // Reconexão automática: se a call cair sem ninguém pedir (internet piscou,
  // servidor reiniciou), entra de novo na mesma sala sozinho em vez de
  // largar a pessoa fora. O próprio LiveKit já tenta retomar a conexão antes
  // de desistir; isto é o plano B quando ele desiste.
  const [reconnecting, setReconnecting] = useState(false);
  const reconnectingRef = useRef(false);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const rejoin = useCallback(() => {
    const tryOnce = async (attempt: number) => {
      const call = activeCallRef.current;
      if (!call) {
        reconnectingRef.current = false;
        setReconnecting(false);
        return;
      }
      try {
        const res = await fetch("/api/livekit/token", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...passwordHeaders() },
          body: JSON.stringify({
            roomId: call.roomId,
            name: loadDisplayName(),
            identity: getIdentity(),
          }),
        });
        const data = await res.json().catch(() => ({}));
        handlePasswordRejection(res, data);
        if (!res.ok) throw new Error(data.error ?? "Falha ao reconectar");
        if (activeCallRef.current?.roomId !== call.roomId) return; // saiu/trocou no meio
        reconnectingRef.current = false;
        setReconnecting(false);
        setTokenInfo({
          roomId: call.roomId,
          token: data.token,
          serverUrl: data.url,
        });
      } catch {
        if (activeCallRef.current?.roomId !== call.roomId) return;
        if (attempt >= 7) {
          reconnectingRef.current = false;
          setReconnecting(false);
          setError(
            "A conexão caiu e não deu pra voltar. Entre de novo no canal.",
          );
          setActiveCall(null);
          return;
        }
        const wait = Math.min(1500 * 2 ** attempt, 15000);
        reconnectTimerRef.current = setTimeout(
          () => void tryOnce(attempt + 1),
          wait,
        );
      }
    };
    void tryOnce(0);
  }, []);

  const leaveCall = useCallback(() => {
    if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
    reconnectingRef.current = false;
    setReconnecting(false);
    setActiveCall(null);
    setTokenInfo(null);
    setError(null);
    setForceMuted(false);
    setForceDeafened(false);
  }, []);

  const handleDisconnected = useCallback(
    (reason?: DisconnectReason) => {
      // Desmontagem da sessão velha durante a reconexão: ignora.
      if (reconnectingRef.current) return;
      const expected =
        reason === DisconnectReason.CLIENT_INITIATED ||
        reason === DisconnectReason.DUPLICATE_IDENTITY ||
        reason === DisconnectReason.PARTICIPANT_REMOVED ||
        reason === DisconnectReason.ROOM_DELETED;
      if (expected || !activeCallRef.current) {
        leaveCall();
        return;
      }
      reconnectingRef.current = true;
      setReconnecting(true);
      setTokenInfo(null);
      rejoin();
    },
    [leaveCall, rejoin],
  );

  const connected = Boolean(
    activeCall && tokenInfo && tokenInfo.roomId === activeCall.roomId,
  );

  const value = useMemo<CallContextValue>(
    () => ({
      activeCall,
      connected,
      error,
      micEnabled,
      deafened,
      forceMuted,
      forceDeafened,
      joinCall,
      leaveCall,
      reconnecting,
      toggleMic,
      toggleDeafen,
      muteForMicTest,
      devicePreferences,
      setDevicePreference,
      videoQuality,
      setVideoQuality,
    }),
    [
      activeCall,
      connected,
      error,
      micEnabled,
      deafened,
      forceMuted,
      forceDeafened,
      joinCall,
      leaveCall,
      reconnecting,
      toggleMic,
      toggleDeafen,
      muteForMicTest,
      devicePreferences,
      setDevicePreference,
      videoQuality,
      setVideoQuality,
    ],
  );

  if (connected) {
    return (
      <CallContext.Provider value={value}>
        <CallLiveKitSession
          token={tokenInfo!.token}
          serverUrl={tokenInfo!.serverUrl}
          roomOptions={roomOptions}
          micEnabled={micEnabled}
          camOnJoin={camOnJoin}
          devicePreferences={devicePreferences}
          deafened={deafened}
          activeCall={activeCall}
          roomRef={roomRef}
          leaveCall={handleDisconnected}
          joinCall={joinCall}
          setMicEnabled={setMicEnabled}
          setDeafened={setDeafened}
          setForceMuted={setForceMuted}
          setForceDeafened={setForceDeafened}
        >
          {children}
        </CallLiveKitSession>
      </CallContext.Provider>
    );
  }

  return <CallContext.Provider value={value}>{children}</CallContext.Provider>;
}
