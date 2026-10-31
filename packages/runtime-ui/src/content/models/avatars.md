# VRM Avatars & Scenes

Aglit supports 3D VRM avatars for voice interactions with lip-sync and expression support.

## VRM File Format

VRM (Virtual Reality Model) is a standard file format for 3D humanoid avatars. It's based on glTF 2.0 and includes:

- 3D mesh and textures
- Bone structure (humanoid rig)
- Blend shapes for expressions
- Lip-sync visemes (mouth shapes)
- Spring bone physics (hair, clothes)

## Finding VRM Avatars

### Official Sources

| Source | URL | Notes |
|--------|-----|-------|
| **VRoid Hub** | https://hub.vroid.com/ | Free and paid avatars, many with commercial use allowed |
| **BOOTH** | https://booth.pm/en/browse/3D%20Models | Japanese marketplace, check license terms |
| **VRoid Studio** | https://vroid.com/studio | Free tool to create your own avatar |

### VRoid Hub

1. Visit [hub.vroid.com](https://hub.vroid.com/)
2. Search for avatars or browse categories
3. Check the **Terms of Use** on each avatar page:
   - ✅ Look for "Commercial use: OK" or "個人・法人問わず商用利用可"
   - ✅ Look for "Credit not required" for easier usage
   - ⚠️ Some avatars require credit or have restrictions

### Creating Your Own (VRoid Studio)

1. Download [VRoid Studio](https://vroid.com/studio) (free)
2. Create or customize an avatar
3. Export as `.vrm` file
4. Place in the models folder

## Installing Custom Avatars

### Location

Place VRM files in the models folder within the user data directory:

```
~/Library/Application Support/Aglit AI/models/        # macOS Production
~/Library/Application Support/Aglit AI (Dev)/models/ # macOS Development
```

### File Naming

Use descriptive, lowercase names:
```
my-avatar.vrm
custom-assistant.vrm
anime-girl.vrm
```

### Registering the Avatar

Add your avatar to `packages/types/src/provider-types.ts`:

```typescript
export const AVATAR_MODELS: AvatarModelInfo[] = [
  { id: 'my-avatar', name: 'My Avatar', path: '/models/my-avatar.vrm' },
];
```

After adding, rebuild the types package:
```bash
pnpm --filter @aglit-ai/types run build
```

---

## Scene Presets

Scenes define the 3D environment around the avatar including background, lighting, and objects.

### Built-in Scenes

| Scene ID | Name | Description |
|----------|------|-------------|
| `office-anime` | Office (Anime) | Anime-style office with desk, chair, and window |

### Scene Structure

Scenes are defined in `packages/desktop-app/src/components/chat/avatar/AvatarScene.tsx`:

```typescript
interface SceneState {
  background: {
    type: 'color' | 'gradient' | 'image' | 'skybox';
    color?: string;
    gradientColors?: [string, string];
    imageUrl?: string;
    skyboxUrl?: string;
  } | null;
  lighting: {
    ambientColor?: string;
    ambientIntensity?: number;
    directionalColor?: string;
    directionalIntensity?: number;
    directionalPosition?: Vector3;
  } | null;
  spawnedObjects: SpawnedObject[];
  materialModifications: MaterialModification[];
}
```

### Adding Objects to Scenes

Objects are defined with position, rotation, scale, and appearance:

```typescript
const MY_OBJECTS: SpawnedObject[] = [
  {
    id: 'floor',
    type: 'plane',
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: -Math.PI / 2, y: 0, z: 0 },
    scale: { x: 6, y: 6, z: 6 },
    color: '#E6D3C2',
  },
  {
    id: 'desk',
    type: 'box',
    position: { x: 0.4, y: 0.35, z: -0.8 },
    scale: { x: 1.4, y: 0.05, z: 0.7 },
    color: '#8B7355',
  },
];
```

### Object Types

| Type | Description |
|------|-------------|
| `plane` | Flat surface (floors, walls) |
| `box` | Rectangular 3D box |
| `sphere` | Sphere shape |
| `cylinder` | Cylinder shape |
| `model` | Load external 3D model (GLTF/GLB) |

### Creating a Custom Scene

1. Define your scene state:

```typescript
const MY_SCENE: SceneState = {
  background: {
    type: 'gradient',
    gradientColors: ['#1a1a2e', '#16213e'],
  },
  lighting: {
    ambientColor: '#ffffff',
    ambientIntensity: 0.6,
    directionalColor: '#ffffff',
    directionalIntensity: 0.8,
    directionalPosition: { x: 5, y: 10, z: 5 },
  },
  spawnedObjects: MY_OBJECTS,
  materialModifications: [],
};
```

2. Register in SCENE_PRESETS:

```typescript
const SCENE_PRESETS: Record<string, SceneState> = {
  'office-anime': DEFAULT_SCENE,
  'my-scene': MY_SCENE,  // Add your scene
};
```

3. Add to `AVATAR_SCENES` in `provider-types.ts`:

```typescript
export const AVATAR_SCENES: AvatarSceneInfo[] = [
  { id: 'office-anime', name: 'Office (Anime)', isDefault: true },
  { id: 'my-scene', name: 'My Scene' },
];
```

---

## Avatar Features

### Expressions (Blend Shapes)

VRM avatars support facial expressions via blend shapes:

| Expression | Description |
|------------|-------------|
| `neutral` | Default relaxed face |
| `happy` | Smiling expression |
| `sad` | Sad/down expression |
| `angry` | Angry expression |
| `surprised` | Surprised/shocked |
| `relaxed` | Calm, half-closed eyes |

### Lip Sync (Visemes)

Aglit automatically lip-syncs avatars during TTS playback using visemes:

Automatic spoken acknowledgements for ordinary voice-mode replies are temporarily disabled. Voice
transcripts and normal reply notifications continue to use the shared message-delivery path. Set
`AGLIT_AUTOMATIC_SPOKEN_REPLIES_ENABLED=true` on the desktop API runtime to restore the prior
automatic acknowledgement behavior; explicit avatar speech actions remain available independently.

| Viseme | Mouth Shape |
|--------|-------------|
| `aa` | Open mouth (ah) |
| `ih` | Slightly open (ih) |
| `ou` | Rounded lips (oh) |
| `ee` | Wide smile (ee) |
| `oh` | Rounded (oh) |

### Animations

| Animation | Description |
|-----------|-------------|
| `idle` | Standing idle, slight breathing |
| `talking` | Subtle gestures while speaking |
| `thinking` | Thoughtful pose |
| `waving` | Wave greeting |

---

## Technical Requirements

### VRM 0.x vs 1.0

Aglit supports both VRM 0.x and VRM 1.0 formats via the `@pixiv/three-vrm` library.

### Performance Tips

- **Polygon count**: Keep under 50,000 triangles for smooth performance
- **Texture size**: 2048x2048 max, 1024x1024 recommended
- **Materials**: Minimize material count (under 10)
- **Blend shapes**: Standard VRM blend shapes work best

### Testing Your Avatar

1. Place the VRM file in the models folder
2. Register it in `AVATAR_MODELS`
3. Open Settings → AI Providers → Avatar
4. Select your avatar
5. Start a voice conversation to test lip-sync

---

## Troubleshooting

### Avatar Not Loading

- Check the file path is correct
- Ensure the VRM file is valid (test in VRoid Hub viewer)
- Check browser console for loading errors

### Lip Sync Not Working

- Ensure TTS is configured and working
- Check that the VRM has viseme blend shapes
- Verify audio is playing (check volume)

### Performance Issues

- Reduce polygon count
- Use smaller textures
- Disable spring bone physics if not needed
- Close other GPU-intensive applications

### Expression Not Changing

- Verify blend shape names match VRM standard
- Check that the avatar has the required blend shapes
- Some avatars may have custom blend shape names
