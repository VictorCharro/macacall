import { RoomEvent } from "livekit-client";

/*
 * `useParticipants()` sem opções re-renderiza com TODO evento da sala,
 * incluindo ActiveSpeakersChanged e ConnectionQualityChanged, que chegam
 * várias vezes por segundo enquanto alguém fala. Cada componente passa só os
 * eventos que mudam o que ele mostra (`updateOnlyOn`).
 */

/** Só quem está na sala (entrou/saiu). */
export const JOIN_LEAVE_EVENTS = [
  RoomEvent.ConnectionStateChanged,
  RoomEvent.ParticipantConnected,
  RoomEvent.ParticipantDisconnected,
];

/** Quem está na sala + nome. */
export const PEOPLE_EVENTS = [...JOIN_LEAVE_EVENTS, RoomEvent.ParticipantNameChanged];

/** Quem está na sala + o que cada um publica. */
export const PUBLICATION_EVENTS = [
  ...JOIN_LEAVE_EVENTS,
  RoomEvent.TrackPublished,
  RoomEvent.TrackUnpublished,
];

/** Tudo que muda a grade da call (sem fala e qualidade de conexão). */
export const STAGE_PARTICIPANT_EVENTS = [
  ...PEOPLE_EVENTS,
  RoomEvent.ParticipantMetadataChanged,
  RoomEvent.ParticipantAttributesChanged,
  RoomEvent.ParticipantPermissionsChanged,
  RoomEvent.TrackMuted,
  RoomEvent.TrackUnmuted,
  RoomEvent.TrackPublished,
  RoomEvent.TrackUnpublished,
  RoomEvent.TrackStreamStateChanged,
  RoomEvent.TrackSubscriptionFailed,
  RoomEvent.TrackSubscriptionPermissionChanged,
  RoomEvent.TrackSubscriptionStatusChanged,
];
