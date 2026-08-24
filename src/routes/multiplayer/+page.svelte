<script>
  import { goto } from "$app/navigation";
  import { page } from "$app/stores";
  import { onDestroy, onMount } from "svelte";

  import { getCampaign, getOfficialCampaigns } from "$lib/campaign";
  import { getLevel } from "$lib/level";
  import { TrysteroTransport } from "$lib/multiplayer/transport/TrysteroTransport.js";
  import { createCourseDescriptor, courseMatchesDescriptor, getCourseSourceId } from "$lib/multiplayer/courseDescriptor.js";
  import { createPlayerIdentity, getOrCreatePlayerId } from "$lib/multiplayer/identity.js";
  import { RoomController } from "$lib/multiplayer/room/RoomController.js";
  import { canStartRoom, ROOM_PHASE } from "$lib/multiplayer/room/roomState.js";
  import { userProfile } from "$lib/stores/profile";
  import { user } from "$lib/user";

  import GameScreen from "../game/components/GameScreen.svelte";
  import { useGame } from "../game/context";

  export let data;

  const { course, current, shots, roomId } = useGame();

  let courses = data.courses;
  let controller = null;
  let roomState = null;
  let playerIdentity = null;
  let roomCode = "";
  let view = "menu";
  let connectionState = "idle";
  let errorMessage = "";
  let busy = false;
  let copied = false;
  let playableCourse = null;
  let courseStatus = "none";
  let courseLoadToken = 0;

  $: isHost = roomState?.hostPlayerId === playerIdentity?.playerId;
  $: localPlayer = roomState?.players.find((player) => player.playerId === playerIdentity?.playerId);
  $: canStart = roomState ? canStartRoom(roomState) : false;
  $: hasRoomCode = roomCode.trim().length > 0;
  $: roomCodeIsValid = normalizeRoomCode(roomCode).length === 6;
  $: if (
    view === "lobby" &&
    roomState?.phase === ROOM_PHASE.STARTING &&
    playableCourse &&
    courseStatus === "ready"
  ) {
    enterGame();
  }

  onMount(async () => {
    const invitedRoomCode = normalizeRoomCode($page.url.searchParams.get("room") || "");
    roomCode = invitedRoomCode;
    try {
      const official = await getOfficialCampaigns();
      if (official?.length) {
        courses = [...courses, ...official];
        await syncSelectedCourse(roomState?.course);
      }
    } catch (error) {
      console.error("Failed to load multiplayer courses", error);
    }
  });

  onDestroy(() => {
    controller?.dispose();
  });

  async function createRoom() {
    const requestedCode = normalizeRoomCode(roomCode);
    if (hasRoomCode && requestedCode.length !== 6) return;

    roomCode = requestedCode || createRoomCode();
    await connectRoom(true);
  }

  async function joinRoom() {
    roomCode = normalizeRoomCode(roomCode);
    if (roomCode.length !== 6) return;
    await connectRoom(false);
  }

  async function connectRoom(isHostRoom) {
    busy = true;
    errorMessage = "";
    courseStatus = "none";
    playableCourse = null;

    try {
      playerIdentity = createPlayerIdentity({
        playerId: getOrCreatePlayerId(),
        nickname: $userProfile?.nickname || $user?.displayName,
        color: $userProfile?.settings?.ballColor,
        avatarUrl: $userProfile?.avatarUrl,
      });

      controller = new RoomController({
        transport: new TrysteroTransport({ appId: "minigolfmania" }),
        player: playerIdentity,
        isHost: isHostRoom,
      });
      controller.onStateChanged(handleRoomState);
      controller.onConnectionChanged((state) => (connectionState = state));
      controller.onError((error) => (errorMessage = friendlyRoomError(error)));

      await controller.connect({ roomId: roomCode });
      roomState = controller.state;
      view = "lobby";
      await syncSelectedCourse(roomState?.course);
    } catch (error) {
      errorMessage = friendlyRoomError(error);
      await controller?.dispose().catch(() => {});
      controller = null;
      roomState = null;
    } finally {
      busy = false;
    }
  }

  function handleRoomState(state) {
    roomState = state;
    void syncSelectedCourse(state.course);
  }

  async function chooseCourse(event) {
    if (!isHost) return;
    const sourceId = event.currentTarget.value;
    const selected = courses.find((candidate) => getCourseSourceId(candidate) === sourceId);
    if (!selected) return;

    busy = true;
    errorMessage = "";
    try {
      const loaded = await loadPlayableCourse(selected);
      playableCourse = loaded;
      courseStatus = "ready";
      controller.setCourse(createCourseDescriptor(loaded));
    } catch (error) {
      courseStatus = "error";
      errorMessage = error.message || "Could not load this course.";
    } finally {
      busy = false;
    }
  }

  async function syncSelectedCourse(descriptor) {
    const token = ++courseLoadToken;
    if (!descriptor) {
      playableCourse = null;
      courseStatus = "none";
      return;
    }
    if (playableCourse && courseMatchesDescriptor(playableCourse, descriptor)) {
      courseStatus = "ready";
      return;
    }

    courseStatus = "loading";
    const candidate = courses.find((course) => getCourseSourceId(course) === descriptor.sourceId);
    if (!candidate) {
      if (token === courseLoadToken) courseStatus = "missing";
      return;
    }

    try {
      const loaded = await loadPlayableCourse(candidate);
      if (token !== courseLoadToken) return;
      if (!courseMatchesDescriptor(loaded, descriptor)) {
        playableCourse = null;
        courseStatus = "mismatch";
        return;
      }
      playableCourse = loaded;
      courseStatus = "ready";
    } catch (error) {
      if (token !== courseLoadToken) return;
      playableCourse = null;
      courseStatus = "error";
      console.error("Failed to load lobby course", error);
    }
  }

  async function loadPlayableCourse(selected) {
    if (Array.isArray(selected.holes) && selected.holes.length > 0) return selected;
    if (!selected.isCampaign || !selected.id) throw new Error("Course data is incomplete.");

    const campaign = selected.levelIds?.length ? selected : await getCampaign(selected.id);
    const sourceLevels = await Promise.all(
      campaign.levelIds.map((levelId) => getLevel(levelId).catch(() => null)),
    );
    const holes = sourceLevels.filter(Boolean).flatMap((level) => level.holes || []);
    if (!holes.length) throw new Error("This campaign has no playable holes.");
    return { ...campaign, holes };
  }

  function toggleReady() {
    if (!localPlayer || courseStatus !== "ready") return;
    errorMessage = "";
    try {
      controller.setReady(!localPlayer.ready);
    } catch (error) {
      errorMessage = friendlyRoomError(error);
    }
  }

  function startMatch() {
    errorMessage = "";
    try {
      controller.start();
    } catch (error) {
      errorMessage = friendlyRoomError(error);
    }
  }

  function enterGame() {
    if (!playableCourse || !controller) return;
    $course = playableCourse;
    $current = 0;
    $shots = playableCourse.holes.map(() => 0);
    $roomId = roomState.roomId;
    view = "game";
  }

  async function leaveRoom() {
    busy = true;
    try {
      await controller?.dispose();
    } finally {
      controller = null;
      roomState = null;
      playableCourse = null;
      courseStatus = "none";
      $course = null;
      $current = null;
      $shots = null;
      $roomId = null;
      view = "menu";
      busy = false;
    }
  }

  async function copyInvite() {
    if (!roomState) return;
    const url = new URL("/multiplayer", window.location.origin);
    url.searchParams.set("room", roomState.roomId);
    try {
      await navigator.clipboard.writeText(url.toString());
      copied = true;
      setTimeout(() => (copied = false), 1500);
    } catch {
      errorMessage = "Could not copy the invite link.";
    }
  }

  function normalizeRoomCode(value) {
    return String(value || "")
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "")
      .slice(0, 6);
  }

  function createRoomCode() {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const bytes = new Uint8Array(6);
    crypto.getRandomValues(bytes);
    return [...bytes].map((value) => alphabet[value % alphabet.length]).join("");
  }

  function friendlyRoomError(error) {
    switch (error?.code) {
      case "ROOM_FULL": return "This room is full.";
      case "MATCH_STARTED": return "This match has already started.";
      case "ROOM_NOT_FOUND": return "No room with that code responded.";
      case "HOST_LEFT": return "The room host disconnected.";
      case "DUPLICATE_PLAYER": return "This player is already connected to the room.";
      case "ROOM_NOT_READY": return "Everyone must be ready before the match can start.";
      default: return error?.message || "Could not connect to the room.";
    }
  }
</script>

{#if view === "game"}
  <div class="w-screen h-screen overflow-hidden bg-[#C4E9CC]">
    <GameScreen
      multiplayerSession={controller.session}
      on:quit={leaveRoom}
    />
  </div>
{:else}
  <div class="w-screen min-h-screen bg-[#C4E9CC] flex flex-col relative overflow-x-hidden">
    <div class="absolute inset-0 overflow-hidden pointer-events-none">
      <div class="absolute -top-32 -left-32 w-96 h-96 bg-white/20 rounded-full blur-[100px]"></div>
      <div class="absolute bottom-0 right-0 w-[30rem] h-[30rem] bg-white/20 rounded-full blur-[120px]"></div>
    </div>

    <div class="relative z-10 w-full max-w-4xl mx-auto p-4 md:p-8 flex flex-col gap-6">
      <div class="flex items-center justify-between gap-4">
        <button
          class="w-12 h-12 rounded-full bg-[#4A4A4A] text-white border-2 border-white shadow-lg font-black"
          aria-label="Back"
          on:click={() => (view === "lobby" ? leaveRoom() : goto("/"))}
        >
          ←
        </button>
        <div class="text-center">
          <h1 class="text-3xl md:text-4xl font-black italic tracking-widest text-[#4A4A4A]">MULTIPLAYER</h1>
          {#if view === "lobby"}
            <p class="text-sm font-bold text-[#4A4A4A]/60">{connectionState}</p>
          {/if}
        </div>
        <div class="w-12"></div>
      </div>

      {#if errorMessage}
        <div class="rounded-2xl bg-red-50/90 border border-red-200 px-4 py-3 text-red-800 font-bold" role="alert">
          {errorMessage}
        </div>
      {/if}

      {#if view === "menu"}
        <div class="w-full max-w-md mx-auto mt-8 rounded-3xl bg-white/55 backdrop-blur-lg border border-white/70 shadow-xl p-6 md:p-8 flex flex-col gap-5">
          <div class="text-center">
            <h2 class="text-2xl font-black text-[#4A4A4A]">Play with friends</h2>
            <p class="mt-1 text-sm font-semibold text-[#4A4A4A]/60">
              Create a private room or join one with its six-character code.
            </p>
          </div>

          <div class="flex flex-col gap-2">
            <label class="font-black text-sm text-[#4A4A4A]" for="room-code">Room code</label>
            <input
              id="room-code"
              bind:value={roomCode}
              on:blur={() => (roomCode = normalizeRoomCode(roomCode))}
              maxlength="6"
              autocomplete="off"
              autocapitalize="characters"
              spellcheck="false"
              placeholder="ABC123"
              class="input w-full rounded-xl bg-white/85 text-center font-mono font-black text-xl tracking-[0.25em] uppercase"
            />
            <p class="min-h-[1rem] text-xs font-semibold text-[#4A4A4A]/55">
              {#if !hasRoomCode}
                Leave empty to create a room with a random code.
              {:else if !roomCodeIsValid}
                Enter exactly six letters or numbers.
              {:else}
                Create this code or join an existing room.
              {/if}
            </p>
          </div>

          <div class="grid grid-cols-2 gap-3">
            <button
              class="py-4 rounded-full bg-gradient-to-b from-[#F6A655] to-[#E57300] text-white font-black tracking-wider shadow-lg disabled:opacity-40"
              disabled={busy || (hasRoomCode && !roomCodeIsValid)}
              on:click={createRoom}
            >
              {busy ? "CONNECTING..." : "CREATE ROOM"}
            </button>

            <button
              class="py-4 rounded-full bg-[#4A4A4A] text-white font-black tracking-wider shadow-lg disabled:opacity-40"
              disabled={busy || !roomCodeIsValid}
              on:click={joinRoom}
            >
              JOIN ROOM
            </button>
          </div>
        </div>
      {:else if roomState}
        <div class="grid grid-cols-1 lg:grid-cols-[1.1fr_0.9fr] gap-5">
          <section class="rounded-3xl bg-white/55 backdrop-blur-lg border border-white/70 shadow-xl p-5 md:p-6">
            <div class="flex flex-wrap items-center justify-between gap-3 mb-5">
              <div>
                <div class="text-xs uppercase tracking-widest font-black text-[#4A4A4A]/50">Room code</div>
                <div class="font-mono text-3xl font-black tracking-[0.18em] text-[#4A4A4A]">{roomState.roomId}</div>
              </div>
              <button class="px-4 py-2 rounded-full bg-white/80 font-black text-sm text-[#4A4A4A] shadow" on:click={copyInvite}>
                {copied ? "COPIED!" : "COPY INVITE"}
              </button>
            </div>

            <h2 class="font-black text-lg text-[#4A4A4A] mb-3">Players · {roomState.players.length}/{roomState.maxPlayers}</h2>
            <div class="flex flex-col gap-3">
              {#each roomState.players as player (player.playerId)}
                <div class="flex items-center gap-3 rounded-2xl bg-white/70 border border-white px-4 py-3">
                  <div class="w-10 h-10 rounded-full border-2 border-white shadow shrink-0" style:background-color={player.color}></div>
                  <div class="min-w-0 flex-1">
                    <div class="font-black text-[#4A4A4A] truncate">
                      {player.name}
                      {#if player.playerId === roomState.hostPlayerId}
                        <span class="ml-2 text-[10px] uppercase tracking-wider text-[#E57300]">Host</span>
                      {/if}
                    </div>
                    <div class="text-xs font-bold text-[#4A4A4A]/50">{player.connection}</div>
                  </div>
                  <div class={`px-3 py-1 rounded-full text-white text-xs font-black tracking-wider ${player.ready ? "bg-[#7ACC52]" : "bg-[#4A4A4A]/20"}`}>
                    {player.ready ? "READY" : "WAITING"}
                  </div>
                </div>
              {/each}
            </div>
          </section>

          <section class="rounded-3xl bg-white/55 backdrop-blur-lg border border-white/70 shadow-xl p-5 md:p-6 flex flex-col gap-5">
            <div>
              <div class="text-xs uppercase tracking-widest font-black text-[#4A4A4A]/50 mb-2">Course</div>
              {#if isHost}
                <select
                  class="select w-full rounded-xl bg-white/85 font-bold text-[#4A4A4A]"
                  value={roomState.course?.sourceId || ""}
                  disabled={busy}
                  on:change={chooseCourse}
                >
                  <option value="" disabled>Select a course</option>
                  {#each courses as candidate}
                    <option value={getCourseSourceId(candidate)}>{candidate.name}</option>
                  {/each}
                </select>
              {:else if roomState.course}
                <div class="rounded-2xl bg-white/70 p-4">
                  <div class="font-black text-xl text-[#4A4A4A]">{roomState.course.name}</div>
                  <div class="text-sm font-bold text-[#4A4A4A]/55">{roomState.course.totalHoles} holes · Par {roomState.course.totalPar}</div>
                </div>
              {:else}
                <div class="rounded-2xl bg-white/60 p-4 text-sm font-bold text-[#4A4A4A]/55">Waiting for the host to select a course.</div>
              {/if}
            </div>

            {#if roomState.course}
              <div class="rounded-2xl border px-4 py-3 text-sm font-bold"
                class:bg-green-50={courseStatus === "ready"}
                class:border-green-200={courseStatus === "ready"}
                class:text-green-800={courseStatus === "ready"}
                class:bg-amber-50={courseStatus !== "ready"}
                class:border-amber-200={courseStatus !== "ready"}
                class:text-amber-800={courseStatus !== "ready"}
              >
                {#if courseStatus === "ready"}
                  Course loaded and verified.
                {:else if courseStatus === "loading"}
                  Loading course…
                {:else if courseStatus === "mismatch"}
                  Your course version does not match the host.
                {:else if courseStatus === "missing"}
                  This course is not available on your client.
                {:else}
                  Course could not be loaded.
                {/if}
              </div>
            {/if}

            <div class="mt-auto flex flex-col gap-3">
              <button
                class="w-full py-3 rounded-full font-black tracking-widest text-white bg-[#7ACC52] disabled:opacity-40"
                disabled={courseStatus !== "ready" || busy}
                on:click={toggleReady}
              >
                {localPlayer?.ready ? "NOT READY" : "READY"}
              </button>

              {#if isHost}
                <button
                  class="w-full py-4 rounded-full font-black text-lg tracking-widest text-white bg-gradient-to-b from-[#F6A655] to-[#E57300] shadow-lg disabled:opacity-40"
                  disabled={!canStart || busy}
                  on:click={startMatch}
                >
                  START MATCH
                </button>
                {#if !canStart}
                  <p class="text-center text-xs font-bold text-[#4A4A4A]/50">Select a course and make sure every connected player is ready.</p>
                {/if}
              {:else}
                <p class="text-center text-sm font-bold text-[#4A4A4A]/55">Waiting for the host to start the match.</p>
              {/if}
            </div>
          </section>
        </div>
      {/if}
    </div>
  </div>
{/if}
