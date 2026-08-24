<script>
  import { interactivity } from "@threlte/extras";
  import Stage from "$lib/scene/Stage.svelte";

  export let course;
  export let current;
  export let remotePlayers = [];

  interactivity();
</script>

{#each course.holes as hole, i (i)}
  {#if i === current}
    <Stage 
      controlPoints={hole.controlPoints} 
      blocks={hole.blocks || []}
      theme={course.theme || "clear"}
      remotePlayers={remotePlayers.filter(
        (player) => player.hole === current && player.position,
      )}
      on:completed
      on:hit
      on:ballmoved
      on:ballstopped
    />
  {/if}
{/each}
