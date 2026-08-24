<script>
  import { T, useThrelte } from "@threlte/core";
  import { Color, Fog } from "three";
  import { themes } from "./themes.js";

  export let theme = "clear";

  const { scene, invalidate } = useThrelte();

  $: activeTheme = themes[theme] || themes.clear;
  $: if (activeTheme) {
    // Scene-level background/fog avoids relying on version-sensitive extras props.
    scene.background = new Color(activeTheme.skyColor);
    scene.fog = new Fog(
      activeTheme.fogColor,
      activeTheme.fogNear,
      activeTheme.fogFar,
    );
    invalidate();
  }
</script>

<T.AmbientLight
  intensity={activeTheme.ambientIntensity}
  color={activeTheme.ambientColor}
/>
<T.DirectionalLight
  position={activeTheme.dirPosition}
  intensity={activeTheme.dirIntensity}
  color={activeTheme.dirColor}
  castShadow
  shadow.mapSize.width={2048}
  shadow.mapSize.height={2048}
/>
