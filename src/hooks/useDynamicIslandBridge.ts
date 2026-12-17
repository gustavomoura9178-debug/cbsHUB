import { useEffect } from "react";
import { useHubStore, type HubState } from "../store/useHubStore";
import { webrtcEngine } from "../lib/webrtcEngine";
import type { IslandCallStatePayload } from "../types/cbshub";

function resolveCallRoomName(state: HubState): string {
  if (state.activeContext?.type === "room") {
    return state.activeContext.name || `#${state.activeContext.slug}`;
  }
  if (state.activeContext?.type === "dm") {
    return state.activeContext.friend.nickname || "Chamada 1:1";
  }
  if (state.activeFriend?.nickname) {
    return state.activeFriend.nickname;
  }
  if (state.roomId) {
    return `#${state.roomId}`;
  }
  return "cbsHUB";
}

function buildIslandState(state: HubState): IslandCallStatePayload {
  const inCallParticipants = Object.values(state.participants)
    .filter((p) => p.inVoiceCall)
    .map((p) => ({
      id: p.peerId,
      name: p.nickname,
      avatar: null,
      speaking: Boolean(p.isSpeaking && !p.isMuted),
      muted: Boolean(p.isMuted),
      deafened: Boolean(p.isDeafened),
      screen_sharing: Boolean(p.isScreenSharing),
    }));

  // Garante que o usuário local apareça mesmo enquanto os participantes sincronizam
  if (state.inVoiceCall && inCallParticipants.length === 0) {
    inCallParticipants.push({
      id: state.localPeerId || state.authUserId || state.clientId,
      name: state.nickname || "Você",
      avatar: null,
      speaking: Boolean(state.isLocalSpeaking && !state.isMuted),
      muted: Boolean(state.isMuted),
      deafened: Boolean(state.isDeafened),
      screen_sharing: Boolean(state.isScreenSharing),
    });
  }

  return {
    in_call: Boolean(state.inVoiceCall),
    room_name: resolveCallRoomName(state),
    muted: Boolean(state.isMuted),
    deafened: Boolean(state.isDeafened),
    screen_sharing: Boolean(state.isScreenSharing),
    participants: inCallParticipants,
  };
}

/**
 * Sincroniza estado de chamadas (Salas e DMs 1:1) e novas mensagens com o Dynamic Island Win
 * via IPC do Electron sem causar re-renders na árvore do App.
 */
export function useDynamicIslandBridge(): void {
  useEffect(() => {
    const api = window.cbsHubAPI;
    if (!api?.sendIslandState) return;

    let lastSerialized = "";
    let lastMessageId = "";

    const initialState = useHubStore.getState();
    const initialMsgs = initialState.messages;
    if (initialMsgs.length > 0) {
      lastMessageId = initialMsgs[initialMsgs.length - 1].id;
    }

    const pushIfChanged = (state: HubState) => {
      const payload = buildIslandState(state);
      const serialized = JSON.stringify(payload);
      if (serialized !== lastSerialized) {
        lastSerialized = serialized;
        api.sendIslandState?.(payload);
      }
    };

    pushIfChanged(initialState);

    const unsubscribeStore = useHubStore.subscribe((state) => {
      pushIfChanged(state);

      if (api.sendIslandMessage && state.messages.length > 0) {
        const latest = state.messages[state.messages.length - 1];
        const myId = state.authUserId || state.clientId;
        if (
          latest.id !== lastMessageId &&
          latest.type === "user" &&
          !latest.deleted &&
          latest.authorClientId !== myId
        ) {
          lastMessageId = latest.id;
          api.sendIslandMessage({
            sender: latest.authorNickname,
            text: latest.content.slice(0, 140),
            channel: latest.roomId || latest.channelId || null,
            timestamp: Math.floor(latest.createdAt / 1000),
          });
        } else if (latest.id !== lastMessageId) {
          lastMessageId = latest.id;
        }
      }
    });

    const unsubscribeCommands = api.onIslandCommand?.((action) => {
      switch (action) {
        case "toggle_mute":
          webrtcEngine.toggleMute();
          break;
        case "toggle_deafen":
          webrtcEngine.toggleDeafen();
          break;
        case "leave_call":
          webrtcEngine.leaveVoiceCall();
          break;
        case "toggle_screen_share": {
          const st = useHubStore.getState();
          if (st.isScreenSharing) {
            webrtcEngine.stopScreenShare();
          } else {
            st.setIsScreenPickerOpen(true);
          }
          break;
        }
        default:
          break;
      }
    });

    return () => {
      unsubscribeStore();
      unsubscribeCommands?.();
    };
  }, []);
}
