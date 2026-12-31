# Credits: 3D David map assets

`props.glb` bundles meshes from two Kenney packs, recoloured to the map's
palette and merged into one vertex-coloured file (no textures):

- **Nature Kit 2.1** by Kenney (www.kenney.nl): trees, bushes, rocks,
  fences, logs, stumps, tents, flowers, grass, wheat, mushrooms, pots,
  campfire, sign.
- **Fantasy Town Kit 2.0** by Kenney (www.kenney.nl): cart, market stall,
  wheel.

`david.glb` is built from two KayKit packs by Kay Lousberg
(www.kaylousberg.com), taken from the npm package
`@nice2dev/assets-3d-games` 1.1.0:

- **KayKit Adventurers** (the Ranger character and its Rig_Medium skeleton).
- **KayKit Character Animations** (Rig_Medium clips: Running_A,
  Jump_Full_Short, Idle_A, Hit_A, Throw, Death_A, Waving, Cheering and
  Sit_Floor_Idle).

Changes made for this game: cape and quiver removed; beard and moustache
removed; brows and nose reshaped; trousers turned into bare legs and boots
into strapped sandals; the texture repainted as a cream tunic, brown belt,
brown hair and leather bracers (512 px); attributes de-quantized to Float32;
a "Slide" clip authored from Sit_Floor_Idle; unused nodes and tracks pruned.

All of the above are released under **Creative Commons Zero (CC0 1.0)**,
http://creativecommons.org/publicdomain/zero/1.0/. Crediting is not required;
we do it anyway.

Everything else in the 3D map (the sling, sheep, haystacks, cottages, well,
stone walls, gates, beams, bridge, clouds, hills and Bethlehem) is built
procedurally in `src/components/runner/david3d/`.
