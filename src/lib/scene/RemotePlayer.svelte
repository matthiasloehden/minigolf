<script>
  import { Vector3 } from "three";
  import { T, useFrame } from "@threlte/core";

  export let position;
  export let size = 0.1;
  export let color = "#FF0000";

  let mesh;
  const initialPosition = [...position];
  const target = new Vector3(...position);

  $: target.set(position[0], position[1], position[2]);

  useFrame(() => {
    if (!mesh) return;
    mesh.position.lerp(target, 0.35);
  });
</script>

<T.Mesh bind:ref={mesh} position={initialPosition}>
  <T.IcosahedronGeometry args={[size, 4]} />
  <T.MeshStandardMaterial {color} transparent opacity={0.8} />
</T.Mesh>
