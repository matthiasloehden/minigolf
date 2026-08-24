<script>
  import { T, useFrame } from "@threlte/core";
  import { RemoteTransformBuffer } from "$lib/multiplayer/RemoteTransformBuffer.js";

  export let position;
  export let sequence = 0;
  export let sampledAt = null;
  export let size = 0.1;
  export let color = "#FF0000";

  let mesh;
  const transform = new RemoteTransformBuffer({ position, sequence, sampledAt });

  $: if (position && sequence > transform.sequence) {
    transform.push({ position, sequence, sampledAt });
  }

  useFrame(() => {
    if (!mesh) return;
    const [x, y, z] = transform.sample();
    mesh.position.set(x, y, z);
  });
</script>

<T.Mesh bind:ref={mesh} position={[...position]}>
  <T.IcosahedronGeometry args={[size, 4]} />
  <T.MeshStandardMaterial {color} transparent opacity={0.8} />
</T.Mesh>
