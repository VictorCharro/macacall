"use client";

import { useEffect, useRef, useState } from "react";
import { Track, type Participant } from "livekit-client";

/**
 * "Está falando?" medido aqui mesmo, no áudio que já chega no navegador, em
 * vez de esperar o aviso do servidor (ActiveSpeakersChanged do LiveKit, que
 * vem com uns 300-600 ms de atraso). Acende no mesmo instante em que o volume
 * passa do limite e só apaga depois de ~300 ms de silêncio, pra não piscar
 * entre uma palavra e outra.
 */
const THRESHOLD = 0.018; // RMS (0..1) -- voz normal passa fácil, ruído de fundo não
const RELEASE_MS = 300;
const TICK_MS = 50;

let sharedCtx: AudioContext | null = null;
function audioContext() {
  if (!sharedCtx || sharedCtx.state === "closed") sharedCtx = new AudioContext();
  if (sharedCtx.state === "suspended") void sharedCtx.resume();
  return sharedCtx;
}

export function useFastSpeaking(participant: Participant, fallback: boolean): boolean {
  const [speaking, setSpeaking] = useState(false);
  const [measuring, setMeasuring] = useState(false);
  const stateRef = useRef({ speaking: false, lastLoud: 0 });

  useEffect(() => {
    let source: MediaStreamAudioSourceNode | null = null;
    let analyser: AnalyserNode | null = null;
    let current: MediaStreamTrack | null = null;
    const data = new Float32Array(512);

    function teardown() {
      source?.disconnect();
      source = null;
      analyser = null;
      current = null;
    }

    const id = window.setInterval(() => {
      const pub = participant.getTrackPublication(Track.Source.Microphone);
      const mst = pub && !pub.isMuted ? pub.track?.mediaStreamTrack ?? null : null;

      if (mst !== current) {
        teardown();
        if (mst && mst.readyState === "live") {
          try {
            const ctx = audioContext();
            source = ctx.createMediaStreamSource(new MediaStream([mst]));
            analyser = ctx.createAnalyser();
            analyser.fftSize = 512;
            source.connect(analyser);
            current = mst;
          } catch {
            teardown();
          }
        }
        setMeasuring(Boolean(analyser));
      }

      const now = performance.now();
      let loud = false;
      if (analyser) {
        analyser.getFloatTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
        loud = Math.sqrt(sum / data.length) > THRESHOLD;
      }
      const s = stateRef.current;
      if (loud) s.lastLoud = now;
      const next = loud || (s.speaking && now - s.lastLoud < RELEASE_MS);
      if (next !== s.speaking) {
        s.speaking = next;
        setSpeaking(next);
      }
    }, TICK_MS);

    return () => {
      window.clearInterval(id);
      teardown();
    };
  }, [participant]);

  // Sem como medir (track ainda não chegou, navegador sem WebAudio): usa o
  // aviso do servidor mesmo.
  return measuring ? speaking : fallback;
}
