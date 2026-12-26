"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, Mic, Video, Volume2, Gauge, Keyboard, SlidersHorizontal, Bell, AudioLines, Layers, AppWindow, Headphones, Square, TreePine } from "lucide-react";
import { BrandLogo, SeasonSettingsTab, useSeasonState } from "@/components/Seasonal";
import { startMicTest, type MicTestFilter, type MicTestHandle } from "@/lib/micTest";
import { WindowsTab } from "@/components/WindowsTab";
import { OverlayTab } from "@/components/OverlayTab";
import { desktopOverlay } from "@/lib/overlay";
import {
  NOISE_FILTER_OPTIONS,
  getNoiseFilterKind,
  getNoiseFilterStatus,
  onNoiseFilterChange,
  onNoiseFilterStatus,
  setNoiseFilterKind,
  type NoiseFilterKind,
  type NoiseFilterStatus,
} from "@/lib/noiseFilter";
import { playSound, setSoundsEnabled, soundsEnabled } from "@/lib/sounds";
import { ShortcutsTab } from "@/components/ShortcutsTab";
import { useCall, type DeviceKind } from "@/components/CallProvider";
import {
  getCallDeviceLabels,
  onCallDeviceLabelsChange,
  requestCallDeviceLabels,
  type CallDeviceLabels,
} from "@/lib/followDevices";
import { VIDEO_QUALITY_LABELS, VIDEO_QUALITY_ORDER } from "@/lib/callQuality";

type DeviceOption = { deviceId: string; label: string };

const SUPPORTS_OUTPUT_SELECTION =
  typeof window !== "undefined" && "setSinkId" in HTMLMediaElement.prototype;

function micErrorMessage(e: unknown) {
  const name = e instanceof Error ? e.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "O Windows ou o navegador bloqueou o microfone. No Windows: Configurações > Privacidade e segurança > Microfone > ligue \"Permitir que aplicativos da área de trabalho acessem o microfone\".";
  }
  if (name === "NotReadableError") {
    return "O microfone está ocupado ou travado por outro programa. Feche o que estiver usando ele e abra as configurações de novo.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return "Nenhum microfone encontrado. Confira se ele está conectado.";
  }
  return `Não consegui abrir o microfone pro teste de nível (${name || "erro desconhecido"}). Dá pra escolher os dispositivos abaixo mesmo assim.`;
}

/** O que a call está usando agora (lib/followDevices.ts). Atualiza quando
 * algum aparelho muda, pra dar pra ver o fone novo assumir. */
function useCallDeviceLabels() {
  const [labels, setLabels] = useState<CallDeviceLabels>(getCallDeviceLabels);
  useEffect(() => {
    const off = onCallDeviceLabelsChange(setLabels);
    requestCallDeviceLabels();
    // Depois que a call troca de aparelho (até ~15 s depois do aviso).
    const timers: number[] = [];
    function onChange() {
      timers.splice(0).forEach((t) => window.clearTimeout(t));
      for (const ms of [1000, 3000, 6000, 10000, 17000]) {
        timers.push(window.setTimeout(requestCallDeviceLabels, ms));
      }
    }
    navigator.mediaDevices?.addEventListener?.("devicechange", onChange);
    return () => {
      off();
      timers.forEach((t) => window.clearTimeout(t));
      navigator.mediaDevices?.removeEventListener?.("devicechange", onChange);
    };
  }, []);
  return labels;
}

function InUse({ label }: { label?: string }) {
  if (!label) return null;
  return <p className="mt-1 truncate text-xs text-muted">Na call agora: {label}</p>;
}

function VoiceVideoTab() {
  const inUse = useCallDeviceLabels();
  const { devicePreferences, setDevicePreference, videoQuality, setVideoQuality } =
    useCall();
  const [mics, setMics] = useState<DeviceOption[]>([]);
  const [cameras, setCameras] = useState<DeviceOption[]>([]);
  const [speakers, setSpeakers] = useState<DeviceOption[]>([]);
  const [permissionError, setPermissionError] = useState<string | null>(null);
  const [level, setLevel] = useState(0);

  const meterStreamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function openMic(): Promise<MediaStream> {
      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: devicePreferences.audioinput ? { deviceId: devicePreferences.audioinput } : true,
          video: false,
        });
      } catch (e) {
        // Mic salvo pode ter sumido (fone desplugado): tenta o padrão.
        if (!devicePreferences.audioinput) throw e;
        return navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      }
    }

    async function loadDevices() {
      // Labels só aparecem depois da permissão -- e o mesmo stream alimenta
      // o medidor de nível. Se o mic falhar, a lista aparece mesmo assim.
      try {
        const stream = await openMic();
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        meterStreamRef.current = stream;
        startMeter(stream);
      } catch (e) {
        if (!cancelled) setPermissionError(micErrorMessage(e));
      }

      await listDevices();
    }

    // Fone ligado/desligado com as configurações abertas: atualiza a lista.
    async function listDevices() {
      try {
        const all = await navigator.mediaDevices.enumerateDevices();
        if (cancelled) return;
        setMics(
          all
            .filter((d) => d.kind === "audioinput")
            .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Microfone ${i + 1}` })),
        );
        setCameras(
          all
            .filter((d) => d.kind === "videoinput")
            .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Câmera ${i + 1}` })),
        );
        setSpeakers(
          all
            .filter((d) => d.kind === "audiooutput")
            .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Saída ${i + 1}` })),
        );
      } catch {
        // sem lista de dispositivos: fica só o "Padrão do sistema"
      }
    }

    loadDevices();
    navigator.mediaDevices?.addEventListener?.("devicechange", listDevices);
    return () => {
      cancelled = true;
      navigator.mediaDevices?.removeEventListener?.("devicechange", listDevices);
      stopMeter();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    };
  }, []);

  function startMeter(stream: MediaStream) {
    const ctx = new AudioContext();
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    audioContextRef.current = ctx;

    const data = new Uint8Array(analyser.frequencyBinCount);
    function tick() {
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (const v of data) {
        const centered = v - 128;
        sum += centered * centered;
      }
      const rms = Math.sqrt(sum / data.length) / 128;
      setLevel(Math.min(1, rms * 4));
      rafRef.current = requestAnimationFrame(tick);
    }
    tick();
  }

  function stopMeter() {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    audioContextRef.current?.close().catch(() => {});
    meterStreamRef.current?.getTracks().forEach((t) => t.stop());
  }

  async function selectDevice(kind: DeviceKind, deviceId: string) {
    setDevicePreference(kind, deviceId);
    if (kind === "audioinput") {
      // Restart the meter against the newly chosen mic.
      stopMeter();
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { deviceId },
          video: false,
        });
        meterStreamRef.current = stream;
        startMeter(stream);
      } catch {
        // Device picked but meter restart failed -- not worth surfacing.
      }
    }
  }

  return (
    <>
        {permissionError && (
          <p className="mb-4 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">{permissionError}</p>
        )}
        {(
          <div className="grid gap-x-6 gap-y-5 md:grid-cols-2">
            <div>
              <label className="mb-1.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-muted">
                <Mic className="h-3.5 w-3.5" />
                Microfone
              </label>
              <select
                value={devicePreferences.audioinput ?? ""}
                onChange={(e) => selectDevice("audioinput", e.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
              >
                <option value="">Padrão do sistema</option>
                {mics.map((m) => (
                  <option key={m.deviceId} value={m.deviceId}>
                    {m.label}
                  </option>
                ))}
              </select>
              <InUse label={inUse.mic} />
            </div>

            <div>
              <label className="mb-1.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-muted">
                <Video className="h-3.5 w-3.5" />
                Câmera
              </label>
              <select
                value={devicePreferences.videoinput ?? ""}
                onChange={(e) => selectDevice("videoinput", e.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
              >
                <option value="">Padrão do sistema</option>
                {cameras.map((c) => (
                  <option key={c.deviceId} value={c.deviceId}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>

            {SUPPORTS_OUTPUT_SELECTION && (
              <div>
                <label className="mb-1.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-muted">
                  <Volume2 className="h-3.5 w-3.5" />
                  Saída de áudio
                </label>
                <select
                  value={devicePreferences.audiooutput ?? ""}
                  onChange={(e) => selectDevice("audiooutput", e.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
                >
                  <option value="">Padrão do sistema</option>
                  {speakers.map((s) => (
                    <option key={s.deviceId} value={s.deviceId}>
                      {s.label}
                    </option>
                  ))}
                </select>
                <InUse label={inUse.output} />
              </div>
            )}

            <div>
              <label className="mb-1.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-muted">
                <Gauge className="h-3.5 w-3.5" />
                Qualidade da câmera e do áudio
              </label>
              <select
                value={videoQuality}
                onChange={(e) => setVideoQuality(e.target.value as typeof videoQuality)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
              >
                {VIDEO_QUALITY_ORDER.map((q) => (
                  <option key={q} value={q}>
                    {VIDEO_QUALITY_LABELS[q]}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[11px] text-muted">
                &ldquo;Automática&rdquo; já ajusta a resolução pro seu aparelho (celular usa menos
                que desktop). &ldquo;Economia de dados&rdquo; prioriza conexões fracas;
                &ldquo;Alta qualidade&rdquo; usa mais internet e bateria. Aplica na hora. A qualidade
                da tela compartilhada é escolhida no botão de compartilhar.
              </p>
            </div>

            <NoiseFilterSelect />
            <MicTest idleLevel={level} />
            <SoundsToggle />

            <p className="text-[11px] text-muted md:col-span-2">
              Trocar dispositivo aqui aplica na hora se você já estiver numa call, e vale como
              padrão pra próxima vez que entrar em uma.
            </p>
          </div>
        )}
    </>
  );
}

type SettingsTab = "voice" | "shortcuts" | "overlay" | "windows" | "season";

const TABS: { id: SettingsTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "voice", label: "Voz e vídeo", icon: SlidersHorizontal },
  { id: "shortcuts", label: "Atalhos", icon: Keyboard },
  { id: "overlay", label: "Jogo e overlay", icon: Layers },
  { id: "windows", label: "Windows", icon: AppWindow },
  // Só aparece na época (15/12 a 06/01), ver src/lib/season.ts.
  { id: "season", label: "Fim de ano", icon: TreePine },
];

/**
 * Configurações do usuário (engrenagem): modal grande no meio da tela, no
 * mesmo visual do seletor "Transmitir tela". Vai por portal pro <body> --
 * renderizado dentro da barra lateral ele ficava preso nela.
 */
export function SettingsModal({ onClose }: { onClose: () => void }) {
  const [tab, setTab] = useState<SettingsTab>("voice");
  // Overlay só existe no app desktop.
  const hasOverlay = Boolean(desktopOverlay());
  const inSeason = Boolean(useSeasonState().season);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex animate-overlay-in items-center justify-center bg-black/70 p-4 sm:p-8"
      onClick={onClose}
    >
      <div
        className="relative flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl animate-modal-in"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Fechar"
          className="absolute right-4 top-4 rounded-md p-1.5 text-muted transition hover:bg-card-2 hover:text-accent"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="flex flex-col items-center px-6 pb-4 pt-6 text-center">
          <span className="mb-3">
            <BrandLogo size={44} className="rounded-xl" />
          </span>
          <h2 className="text-xl font-black text-accent">Configurações</h2>
          <p className="mt-1 text-sm text-muted">Microfone, câmera, som e atalhos do MacaCall</p>
        </div>

        <div className="flex gap-6 border-b border-border px-6">
          {TABS.filter(
            (t) =>
              (t.id === "season" ? inSeason : t.id !== "overlay" && t.id !== "windows") ||
              (hasOverlay && (t.id === "overlay" || t.id === "windows")),
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`-mb-px flex items-center gap-2 border-b-2 pb-3 text-sm font-semibold transition ${
                tab === t.id
                  ? "border-primary text-accent"
                  : "border-transparent text-muted hover:text-accent"
              }`}
            >
              <t.icon className="h-4 w-4" />
              {t.label}
            </button>
          ))}
        </div>

        <div className="scroll-hover min-h-0 flex-1 overflow-y-auto px-6 py-5">
          {tab === "voice" ? (
            <VoiceVideoTab />
          ) : tab === "shortcuts" ? (
            <ShortcutsTab />
          ) : tab === "windows" ? (
            <WindowsTab />
          ) : tab === "season" ? (
            <SeasonSettingsTab />
          ) : (
            <OverlayTab />
          )}
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-border bg-card-2/40 px-6 py-4">
          <p className="text-xs text-muted">Tudo é salvo na hora.</p>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-primary px-6 py-2.5 text-sm font-bold text-primary-foreground transition hover:brightness-110"
          >
            Pronto
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function SoundsToggle() {
  const [on, setOn] = useState(() => soundsEnabled());
  return (
    <button
      type="button"
      onClick={() => {
        const next = !on;
        setOn(next);
        setSoundsEnabled(next);
        if (next) playSound("join");
      }}
      className="flex items-center justify-between rounded-lg border border-border bg-background px-3 py-2.5 text-left text-sm text-foreground transition hover:border-secondary/60 md:col-span-2"
    >
      <span className="flex items-center gap-2">
        <Bell className="h-4 w-4 text-muted" />
        Sons de entrar, sair, mutar e ensurdecer
      </span>
      <span
        className={`relative h-5 w-9 shrink-0 rounded-full transition ${on ? "bg-secondary" : "bg-card-3"}`}
      >
        <span
          className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${on ? "left-[18px]" : "left-0.5"}`}
        />
      </span>
    </button>
  );
}

const ENGINE_NAME = { deepfilternet: "DeepFilterNet", rnnoise: "RNNoise" } as const;

const TEST_FILTER_NAME: Record<MicTestFilter, string> = { ...ENGINE_NAME, off: "sem filtro" };

/**
 * Teste de microfone: você se escuta passando pelo mesmo mic, filtro de
 * ruído e saída de áudio da call (src/lib/micTest.ts). Na call, muta o seu
 * mic e o som que você recebe enquanto testa e devolve como estava ao parar,
 * trocar de aba ou fechar as configurações.
 */
function MicTest({ idleLevel }: { idleLevel: number }) {
  const { connected, devicePreferences, muteForMicTest } = useCall();
  const [testing, setTesting] = useState(false);
  const [filterKind, setFilterKind] = useState<NoiseFilterKind>(() => getNoiseFilterKind());
  const [testLevel, setTestLevel] = useState(0);
  const [active, setActive] = useState<MicTestFilter | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [overload, setOverload] = useState(false);
  const handleRef = useRef<MicTestHandle | null>(null);
  const sinkId = devicePreferences.audiooutput ?? "";

  useEffect(() => onNoiseFilterChange(setFilterKind), []);

  // Na call: mutado enquanto testa (inclusive se entrar numa call no meio).
  useEffect(() => {
    if (!testing || !connected) return;
    muteForMicTest(true);
    return () => muteForMicTest(false);
  }, [testing, connected, muteForMicTest]);

  // Liga o teste; troca de mic ou de filtro reinicia na hora.
  useEffect(() => {
    if (!testing) return;
    let cancelled = false;
    startMicTest({
      deviceId: devicePreferences.audioinput || undefined,
      sinkId: sinkId || undefined,
      filter: filterKind,
      onLevel: (l) => {
        if (!cancelled) setTestLevel(l);
      },
      onOverload: () => {
        if (!cancelled) setOverload(true);
      },
    })
      .then((h) => {
        if (cancelled) return h.stop();
        handleRef.current = h;
        setActive(h.filter);
      })
      .catch((e) => {
        if (cancelled) return;
        setError(micErrorMessage(e));
        setTesting(false);
      });
    return () => {
      cancelled = true;
      handleRef.current?.stop();
      handleRef.current = null;
      setTestLevel(0);
      setActive(null);
      setOverload(false);
    };
    // sinkId fica de fora: troca de saída aplica sem reiniciar (abaixo).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [testing, devicePreferences.audioinput, filterKind]);

  useEffect(() => {
    handleRef.current?.setSinkId(sinkId);
  }, [sinkId]);

  const level = testing ? testLevel : idleLevel;
  let hint: string;
  if (error) hint = error;
  else if (!testing) hint = "Fale algo pra ver o nível. Em \u201cTestar\u201d você se escuta com o filtro escolhido, do jeito que os outros te ouvem. Use fone: na caixa de som dá microfonia.";
  else if (!active)
    hint = filterKind === "deepfilternet" ? "Carregando o filtro (na primeira vez o DeepFilterNet baixa ~22 MB)..." : "Abrindo o microfone...";
  else
    hint = `Você está se escutando (filtro: ${TEST_FILTER_NAME[active]}).${
      active !== filterKind && filterKind !== "off" ? " O filtro escolhido não carregou neste aparelho." : ""
    }${connected ? " A call fica mutada até você parar o teste." : ""}`;

  return (
    <div className="md:col-span-2">
      <label className="mb-1.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-muted">
        <Headphones className="h-3.5 w-3.5" />
        Teste de microfone
      </label>
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => {
            setError(null);
            setTesting((t) => !t);
          }}
          className={`flex shrink-0 items-center gap-2 rounded-lg px-4 py-2 text-sm font-bold transition hover:brightness-110 ${
            testing ? "bg-danger text-white" : "bg-primary text-primary-foreground"
          }`}
        >
          {testing ? <Square className="h-3.5 w-3.5 fill-current" /> : <Mic className="h-4 w-4" />}
          {testing ? "Parar teste" : "Testar"}
        </button>
        <div className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-card-3">
          <div
            className="h-full rounded-full bg-secondary transition-[width] duration-75"
            style={{ width: `${Math.round(level * 100)}%` }}
          />
        </div>
      </div>
      <p className={`mt-1 text-[11px] ${error ? "text-danger" : "text-muted"}`}>
        {hint}
        {overload && testing && (
          <span className="mt-0.5 block text-danger">
            {connected
              ? "O PC apertou com dois filtros ligados (o da call e o do teste), o áudio do teste pode picotar. Na call, sozinho, costuma ir bem."
              : "Seu PC não está dando conta do DeepFilterNet (o áudio pode picotar). Na call o MacaCall troca sozinho pro RNNoise."}
          </span>
        )}
      </p>
    </div>
  );
}

function statusText(s: NoiseFilterStatus) {
  if (s.state === "loading")
    return s.kind === "deepfilternet"
      ? "Carregando o DeepFilterNet (na primeira vez baixa ~22 MB; enquanto isso o mic vai sem filtro)..."
      : "Carregando o RNNoise...";
  if (s.state === "on") return `Ativo agora: ${ENGINE_NAME[s.kind]}.`;
  if (s.state === "off") return "Ativo agora: sem filtro.";
  return null;
}

function NoiseFilterSelect() {
  const [kind, setKind] = useState<NoiseFilterKind>(() => getNoiseFilterKind());
  const [status, setStatus] = useState<NoiseFilterStatus>(() => getNoiseFilterStatus());
  useEffect(() => onNoiseFilterChange(setKind), []);
  useEffect(() => onNoiseFilterStatus(setStatus), []);
  const current = NOISE_FILTER_OPTIONS.find((o) => o.id === kind) ?? NOISE_FILTER_OPTIONS[0];
  const live = statusText(status);
  return (
    <div className="md:col-span-2">
      <label className="mb-1.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-muted">
        <AudioLines className="h-3.5 w-3.5" />
        Supressão de ruído no microfone
      </label>
      <select
        value={kind}
        onChange={(e) => setNoiseFilterKind(e.target.value as NoiseFilterKind)}
        className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
      >
        {NOISE_FILTER_OPTIONS.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
      <p className="mt-1 text-[11px] text-muted">
        {current.hint} Troca na hora, mesmo no meio da call. Roda no seu PC, ninguém mais precisa mudar nada.
        {live && <span className="mt-0.5 block text-foreground/80">{live}</span>}
      </p>
    </div>
  );
}

