<script>
  import { page } from "$app/stores";
  import { onMount, onDestroy } from "svelte";
  import { get } from "svelte/store";
  import { bgm } from "$lib/stores/audio";
  import { userProfile } from "$lib/stores/profile";
  import { GameMultiplayer } from "$lib/multiplayer/GameMultiplayer.js";
  import { TrysteroTransport } from "$lib/multiplayer/transport/TrysteroTransport.js";

  import { T } from "@threlte/core";
  import GameScene from "./scene/GameScene.svelte";
  import Indicators from "./ui/Indicators.svelte";
  import Header from "./ui/Header.svelte";
  import ScoreboardModal from "./modal/ScoreboardModal.svelte";
  import Scene from "$lib/component/Scene.svelte";
  import StageCompleteModal from "./modal/StageCompleteModal.svelte";
  import { useGame } from "../context";

  export let multiplayerSession = null;

  const { course, current, shots, roomId } = useGame();
  const debug = $page.url.searchParams.has("debug");

  let modal = "";
  let multiplayer = null;
  let multiplayerState = "idle";
  let remotePlayers = [];
  let localBallPosition = null;

  const THEME_MUSIC = {
    clear: "/sounds/clear_theme.mp3",
    sunset: "/sounds/clear_theme.mp3", // Using clear theme for all for the moment
    night: "/sounds/clear_theme.mp3",
    vaporwave: "/sounds/clear_theme.mp3",
  };

  const THEME_VOLUMES = {
    clear: 0.4,
    sunset: 0.15, // Sunset is louder, turn it down
    night: 0.4,
    vaporwave: 0.4,
  };

  onMount(() => {
    const theme = $course?.theme || "clear";
    const bgmSrc = THEME_MUSIC[theme] || THEME_MUSIC["clear"];
    const vol = THEME_VOLUMES[theme] || 0.4;
    bgm.play(bgmSrc, vol);

    if ($roomId) {
      startMultiplayer($roomId);
    }
  });

  onDestroy(() => {
    bgm.stop();
    multiplayer?.dispose();
  });

  function localState() {
    return {
      hole: get(current) ?? 0,
      position: localBallPosition,
      shots: [...(get(shots) ?? [])],
      completed: modal === "completed",
      color: get(userProfile)?.settings?.ballColor || "#FF0000",
    };
  }

  async function startMultiplayer(activeRoomId) {
    multiplayer = new GameMultiplayer({
      ...(multiplayerSession
        ? { session: multiplayerSession }
        : { transport: new TrysteroTransport({ appId: "minigolfmania" }) }),
      getLocalState: localState,
      onRemoteState: (peerId, state) => {
        const player = { peerId, ...state };
        const existing = remotePlayers.some(
          (remote) => remote.peerId === peerId,
        );

        remotePlayers = existing
          ? remotePlayers.map((remote) =>
              remote.peerId === peerId ? player : remote,
            )
          : [...remotePlayers, player];
      },
      onRemoteLeft: (peerId) => {
        remotePlayers = remotePlayers.filter(
          (remote) => remote.peerId !== peerId,
        );
      },
    });

    multiplayer.onStateChanged((state) => {
      multiplayerState = state;
    });

    try {
      await multiplayer.connect({ roomId: activeRoomId });
      multiplayerState = multiplayer.state;
    } catch (error) {
      console.error("Failed to connect multiplayer room", error);
      multiplayerState = "disconnected";
    }
  }

  function publishState() {
    multiplayer?.publishState();
  }
</script>

<Scene {debug}>
  <GameScene
    course={$course}
    current={$current}
    {remotePlayers}
    on:completed={(event) => {
      if (Array.isArray(event.detail)) {
        localBallPosition = [...event.detail];
        multiplayer?.publishBallPosition(localBallPosition, $current, { force: true });
      }
      modal = "completed";
      publishState();
    }}
    on:hit={() => {
      $shots[$current] += 1;
      publishState();
    }}
    on:ballmoved={(event) => {
      localBallPosition = [...event.detail];
      multiplayer?.publishBallPosition(localBallPosition, $current);
    }}
    on:ballstopped={(event) => {
      localBallPosition = [...event.detail];
      multiplayer?.publishBallPosition(localBallPosition, $current, { force: true });
      publishState();
    }}
  />
  <div class="fixed top-0 left-0" slot="ui">
    <Header on:quit on:stats={() => (modal = "scoreboard")} />
    
    <div class="fixed top-4 left-0 w-full pointer-events-none flex flex-col items-center justify-start z-50">
      <h2 class="text-xl font-black text-[#4A4A4A] drop-shadow-[0_2px_4px_rgba(255,255,255,0.8)] tracking-wide">{$course?.name || "Untitled Level"}</h2>
      <p class="text-sm font-bold text-[#4A4A4A] drop-shadow-[0_2px_4px_rgba(255,255,255,0.8)] opacity-90">By {$course?.author || "Unknown Player"}</p>
    </div>

    <Indicators />
    {#if modal === "completed"}
      <StageCompleteModal
        on:quit
        on:next={() => {
          modal = "";
          $current += 1;
          localBallPosition = null;
          publishState();
        }}
      />
    {:else if modal === "scoreboard"}
      <ScoreboardModal on:close={() => (modal = "")} />
    {/if}

    {#if $roomId}
      <div
        class="fixed bottom-4 left-4 rounded-xl bg-[#4A4A4A]/90 px-4 py-2 text-white shadow-lg"
      >
        <div class="text-[10px] font-bold uppercase tracking-widest opacity-60">
          Room
        </div>
        <div class="flex items-center gap-2">
          <span class="font-mono font-black tracking-widest">{$roomId}</span>
          <span class="text-xs opacity-70">
            {multiplayerState} · {remotePlayers.length + 1} players
          </span>
        </div>
      </div>
    {/if}
  </div>
</Scene>
