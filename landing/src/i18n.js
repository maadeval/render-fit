export const MAC_INSTALL = 'curl -fsSL https://raw.githubusercontent.com/maadeval/render-fit/main/install.sh | sh';
export const WIN_INSTALL = 'irm https://raw.githubusercontent.com/maadeval/render-fit/main/install.ps1 | iex';
export const CLAUDE_MARKET = '/plugin marketplace add maadeval/render-fit';
export const CLAUDE_PLUGIN = '/plugin install render-fit@render-fit-marketplace';
export const REPO_URL = 'https://github.com/maadeval/render-fit';

export const AGENTS = [
  { id: 'claude', name: 'Claude Code', badge: 'Plugin + /render-fit' },
  { id: 'codex', name: 'Codex CLI', badge: '$render-fit' },
  { id: 'opencode', name: 'opencode', badge: '/render-fit' },
  { id: 'pi', name: 'Pi', badge: '/render-fit' },
  { id: 'gemini', name: 'Gemini CLI', badge: '/render-fit' },
];

export function getInstallSpec(agentId, os = 'macos', lang = 'es') {
  const isWin = os === 'windows';
  const shellCmd = isWin ? WIN_INSTALL : MAC_INSTALL;
  const shellLabel = isWin ? 'PowerShell (Windows)' : 'Terminal (macOS)';
  const isEs = lang === 'es';

  const agentPrompt = isEs
    ? `Instalá render-fit desde ${REPO_URL} (usando ${isWin ? 'install.ps1 en Windows' : 'install.sh en macOS'}) y ayudame a convertir un archivo SketchUp .skp en una página web caminable.`
    : `Install render-fit from ${REPO_URL} (using ${isWin ? 'install.ps1 on Windows' : 'install.sh on macOS'}) and help me turn a SketchUp .skp file into a walkable web page.`;

  if (agentId === 'claude') {
    return {
      agentId,
      os,
      primaryLabel: isEs ? 'En el chat de Claude Code (plugin)' : 'Inside Claude Code chat (plugin)',
      primaryCode: `${CLAUDE_MARKET}\n${CLAUDE_PLUGIN}`,
      altLabel: isEs
        ? `O instalador completo en ${shellLabel} (deja listo Blender, uv y /render-fit directo)`
        : `Or full installer in ${shellLabel} (sets up Blender, uv and bare /render-fit)`,
      altCode: shellCmd,
      invokeCommand: '/render-fit',
      invokeHint: isEs
        ? 'Escribí /render-fit (o /render-fit:render-fit desde el plugin) y respondé las preguntas.'
        : 'Type /render-fit (or /render-fit:render-fit via the plugin) and answer its questions.',
      agentPrompt,
    };
  }

  if (agentId === 'codex') {
    return {
      agentId,
      os,
      primaryLabel: isEs ? `Una sola vez en ${shellLabel}` : `Run once in ${shellLabel}`,
      primaryCode: shellCmd,
      altLabel: '',
      altCode: '',
      invokeCommand: '$render-fit',
      invokeHint: isEs
        ? 'En Codex CLI invocá la skill con $render-fit (o elegila desde /skills) y pasale tu .skp.'
        : 'In Codex CLI invoke the skill with $render-fit (or pick it from /skills) and point to your .skp.',
      agentPrompt,
    };
  }

  return {
    agentId,
    os,
    primaryLabel: isEs ? `Una sola vez en ${shellLabel}` : `Run once in ${shellLabel}`,
    primaryCode: shellCmd,
    altLabel: '',
    altCode: '',
    invokeCommand: '/render-fit',
    invokeHint: isEs
      ? 'Después abrí tu agente, escribí /render-fit y conversá en lenguaje natural.'
      : 'Then open your agent, type /render-fit, and talk in plain language.',
    agentPrompt,
  };
}

export const COPY = {
  es: {
    metaTitle: 'render-fit — De SketchUp a un espacio web caminable',
    nav: {
      pipeline: 'Pipeline',
      workflow: 'Con tu agente',
      demo: 'Demo 3D',
      install: 'Instalar',
      specs: 'Detalles',
      cta: 'Usar ahora',
      langAria: 'Cambiar idioma',
    },
    hero: {
      eyebrow: 'SKETCHUP 2021+  →  BLENDER CYCLES  →  THREE.JS LOCAL',
      title: 'Convertí un .skp en una web donde caminás el espacio.',
      lead: 'Luz global horneada en Blender Cycles, colisiones reales y puertas que se abren al acercarte. Lo instalás una vez desde tu agente de código y corre 100% en tu máquina, sin cuentas ni subir modelos a la nube.',
      primaryCta: 'Instalar en tu agente',
      secondaryCta: 'Caminar demo 3D',
      pills: [
        'Sin tener SketchUp instalado',
        'macOS y Windows · sin permisos de admin',
        'Privado en localhost · sin cuentas',
      ],
      cardTag: 'CORTE AXONOMÉTRICO · ATELIER SOLAR',
      cardCaption: 'Render Cycles pixelado · luz directa + rebote + colisión BVH',
      hotspots: [
        {
          id: 'skp',
          tag: '01 · .skp',
          label: 'Geometría directa',
          detail: 'Lee archivos SketchUp 2021+ con openskp sin abrir SketchUp y detecta niveles, habitaciones y planos CAD.',
        },
        {
          id: 'light',
          tag: '02 · Cycles',
          label: 'Luz horneada',
          detail: 'Hornea iluminación global, sol directo y sondas HDR de reflejos en Blender 5.3 headless.',
        },
        {
          id: 'door',
          tag: '03 · Puertas',
          label: 'Hojas con manija',
          detail: 'Detecta puertas con picaporte, ubica la bisagra del lado opuesto y las abre suaves al pasar.',
        },
        {
          id: 'walk',
          tag: '04 · Web',
          label: 'Recorrido reversible',
          detail: 'Personaje en 3.ª o 1.ª persona con WASD o joystick táctil, sin caídas ni atravesar muros.',
        },
      ],
    },
    pipeline: {
      eyebrow: 'CÓMO FUNCIONA',
      title: 'Tres pasos automáticos, del modelo crudo al navegador.',
      lead: 'Cada etapa tiene presupuesto propio: los modelos livianos salen exactos y los pesados se simplifican solos para seguir andando fluidos en la web.',
      stages: [
        {
          num: '01',
          code: 'openskp + draft',
          title: 'Lee el .skp y arma el borrador',
          body: 'Extrae mallas, texturas y materiales en español, inglés o portugués. Calcula límites 3D, habitaciones cerradas (≥ 3 m²), puertas con manija, lámparas interiores y el lado más abierto para el sol.',
          artifact: '<dir>/<nombre>.json',
          alt: 'Ilustración pixel-art de un volumen SketchUp con ejes X Y Z',
        },
        {
          num: '02',
          code: 'Blender 5.3 Cycles',
          title: 'Valida y hornea la luz real',
          body: 'Antes de hornear comprueba que ningún punto quede atrapado en paredes o sin piso. Luego hornea lightmaps WebP, máscara solar para sombras del personaje y sondas HDR por ambiente.',
          artifact: 'lightmap.webp + probe-*.hdr',
          alt: 'Ilustración pixel-art de una caja de luz Cycles con esfera reflectiva y sol',
        },
        {
          num: '03',
          code: 'Three.js + BVH',
          title: 'Publica y abre el recorrido local',
          body: 'Comprime geometría y texturas en GLB, dibuja los planos CAD exteriores sobre el piso y levanta el visor en localhost con saltos por ambiente, zoom, táctil y primera persona.',
          artifact: 'scene.glb → http://localhost',
          alt: 'Ilustración pixel-art de un personaje cruzando una puerta abierta sobre el disco del escenario',
        },
      ],
    },
    workflow: {
      eyebrow: 'PENSADO PARA NO-DESARROLLADORES',
      title: 'Hablás con tu agente. No escribís comandos.',
      lead: 'Una vez instalado, escribís /render-fit (o simplemente pedís convertir un .skp). La skill chequea si hay versión nueva, instala Blender o Python si faltan y te guía con preguntas simples.',
      stepsLabel: 'Conversación real con /render-fit',
      folderTitle: 'Qué queda guardado en tu carpeta',
      folderTree: `<carpeta>/
├── casa-patio.json       # places, doors, sun, materials
├── casa-patio/           # web lista para caminar
│   ├── space.json
│   ├── scene.glb
│   ├── collision.glb
│   ├── lightmap.webp
│   ├── sunlight.webp
│   └── probe-0.hdr
└── .work/casa-patio/     # intermedios y blender.log`,
      folderNote: 'Podés volver a abrir cualquier espacio cuando quieras sin re-hornear: tu agente corre render-fit preview <carpeta>.',
      updateNote: 'Auto-actualizable: al arrancar consulta si salió una versión nueva en el repositorio y te pregunta antes de actualizar.',
      steps: [
        {
          tab: '1. Inicio',
          user: '/render-fit /Usuarios/ana/Proyectos/CasaPatio.skp',
          agent: 'Revisé actualizaciones (v0.1.0 al día) y verifiqué Blender 5.3 + Python. ¿En qué carpeta querés guardar el espacio web?',
          cmd: 'render-fit version --check && render-fit doctor --json',
        },
        {
          tab: '2. Borrador',
          user: 'Guardalo en ~/Entregas/CasaPatio',
          agent: 'Armé el borrador: encontré 6 ambientes, 4 puertas con manija y planos CAD alrededor. Te abro una vista previa rápida (1 min) para revisar nombres y orientación del sol.',
          cmd: 'render-fit draft CasaPatio.skp --out ~/Entregas/CasaPatio',
        },
        {
          tab: '3. Ajuste',
          user: 'Llamá "Estudio" al Ambiente 2 y girá el sol a la tarde (oeste).',
          agent: 'Listo, actualicé CasaPatio.json y refresqué la vista previa en tu navegador. ¿Horneamos ahora en calidad final?',
          cmd: 'render-fit preview ~/Entregas/CasaPatio/casa-patio.json --out ~/Entregas/CasaPatio',
        },
        {
          tab: '4. Calidad final',
          user: 'Sí, dale calidad final.',
          agent: 'Horneado Cycles completo (5 min, 4.8 MB). Tu espacio ya está abierto en http://localhost:5179 — podés caminarlo con WASD o desde el celular.',
          cmd: 'render-fit build ~/Entregas/CasaPatio/casa-patio.json --out ~/Entregas/CasaPatio',
        },
      ],
    },
    demo: {
      eyebrow: 'DEMO 3D EN VIVO · MOTOR REAL DE RENDER-FIT',
      title: 'Caminá Atelier Solar acá mismo.',
      lead: 'Este pabellón (0.9 MB) fue generado y horneado con el pipeline real de render-fit: lightmap Cycles, 3 sondas HDR, líneas CAD sobre el terreno y una puerta de roble que se abre sola cuando te acercás.',
      posterBadge: 'ESPACIO HORNEADO EN CYCLES · 0.90 MB',
      launchBtn: 'Caminar el espacio 3D',
      loadingLabel: 'Cargando geometría, lightmap y sondas HDR…',
      fallbackNotice: 'WebGL no está disponible en este dispositivo. Abajo ves la maqueta axonométrica y los ambientes del pabellón.',
      pauseNotice: 'Pausado automáticamente mientras está fuera de vista.',
      firstPerson: 'Primera persona',
      thirdPerson: 'Ver personaje',
      fullscreen: 'Pantalla completa',
      exitFullscreen: 'Salir de pantalla completa',
      placesAria: 'Saltar a un ambiente',
      placeNames: {
        'Vista aérea': 'Vista aérea',
        Estudio: 'Estudio',
        Galería: 'Galería',
        Patio: 'Patio',
      },
      controls: [
        { keys: 'WASD / Flechas', action: 'caminar' },
        { keys: 'Shift', action: 'correr' },
        { keys: 'Arrastrar', action: 'mirar' },
        { keys: 'Rueda / Pellizco', action: 'acercar' },
      ],
    },
    install: {
      eyebrow: 'INSTALACIÓN EN UN PASO',
      title: 'Elegí tu agente e instalá render-fit una sola vez.',
      lead: 'Compatible con Claude Code, Codex CLI, opencode, Pi y Gemini CLI en macOS y Windows. Si faltan Node, uv o Blender 5.3, los descarga en tu carpeta de usuario sin pedir sudo ni administrador.',
      agentAria: 'Elegir agente de código',
      osAria: 'Elegir sistema operativo',
      noTermBadge: 'RECOMENDADO SI NO USÁS TERMINAL',
      noTermTitle: 'Pegá esta frase directo en el chat de tu agente',
      noTermBody: 'Tu propio agente corre el instalador por vos, verifica Blender y arranca la conversión.',
      directBadge: 'INSTALACIÓN DIRECTA',
      invokeLabel: 'Después, para convertir cualquier .skp:',
      copy: 'Copiar',
      copied: 'Copiado ✓',
    },
    specs: {
      eyebrow: 'ARQUITECTURA Y LÍMITES REALES',
      title: 'Qué deduce el borrador solo y cómo trata archivos gigantes.',
      lead: 'Sin magia oculta: reglas geométricas claras y presupuestos automáticos probados con modelos reales de hasta 308 MB y 6.9 millones de triángulos.',
      draftTitle: 'Qué arma draft automáticamente',
      draftHeaders: ['Elemento', 'Cómo lo detecta', 'Qué conviene revisar'],
      draftRows: [
        ['Límites y planos CAD', 'Agrupa lo que tiene volumen 3D; líneas y caras planas quedan como dibujo de planta', 'Que ningún pabellón suelto haya quedado afuera'],
        ['Ambientes (places)', 'Uno por habitación cerrada de ≥ 3 m² por piso (máx. 12) + vista aérea inicial', 'Nombres sugeridos según muebles y encuadre'],
        ['Puertas móviles', 'Hoja vertical delgada con manija y paso libre a ambos lados', 'Las puertas modeladas sin picaporte quedan cerradas'],
        ['Sol y lámparas', 'Sol hacia el lado más abierto (40°); una lámpara cálida por cuarto con techo', 'Orientación real del norte e intensidad interior'],
        ['Materiales', 'Palabras clave en español, inglés o portugués (vidrio, metal, madera…)', 'Cristales o metales con nombres genéricos'],
      ],
      budgetTitle: 'Presupuestos y límites técnicos',
      budgetHeaders: ['Parámetro', 'Presupuesto / comportamiento'],
      budgetRows: [
        ['Versiones de SketchUp', 'Archivos .skp 2021 o más nuevos (sin necesitar la app SketchUp instalada).'],
        ['Geometría pesada (900k triángulos)', 'Debajo de 900.000 triángulos sale exacto; encima simplifica componentes densos y hornea luz por vértice en curvas finas.'],
        ['Memoria de texturas y peso web', 'Tope de 700 MB en GPU y meta de 30 MB para scene.glb (un piso chico pesa ~4 MB y hornea en ~5 min en M4 Pro).'],
        ['Iluminación estática', 'La luz queda horneada: mover muebles o cambiar la hora del sol requiere volver a hornear; las puertas conservan la luz de cerradas.'],
      ],
    },
    footer: {
      summary: 'render-fit — CLI multiplataforma + skill agnóstica de agente para recorrer modelos SketchUp en el navegador.',
      credits: 'Tipografía Geist Pixel / Sans / Mono (SIL OFL 1.1). Personaje de prueba Xbot (Mixamo / ejemplos de Three.js: revisá sus términos antes de publicar uso comercial).',
      repoLink: 'Ver repositorio en GitHub',
    },
  },
  en: {
    metaTitle: 'render-fit — From SketchUp to a walkable web space',
    nav: {
      pipeline: 'Pipeline',
      workflow: 'With your agent',
      demo: '3D Demo',
      install: 'Install',
      specs: 'Specs',
      cta: 'Get started',
      langAria: 'Switch language',
    },
    hero: {
      eyebrow: 'SKETCHUP 2021+  →  BLENDER CYCLES  →  LOCAL THREE.JS',
      title: 'Turn any .skp into a web page where you walk the space.',
      lead: 'Global illumination baked in Blender Cycles, solid BVH collisions, and doors that swing open as you walk near. Install once through your coding agent — runs 100% locally on your machine with no accounts or cloud uploads.',
      primaryCta: 'Install in your agent',
      secondaryCta: 'Walk 3D demo',
      pills: [
        'No SketchUp app needed',
        'macOS & Windows · zero admin/sudo',
        'Private on localhost · no accounts',
      ],
      cardTag: 'AXONOMETRIC CUTAWAY · ATELIER SOLAR',
      cardCaption: 'Pixelated Cycles render · direct sun + bounce GI + BVH collisions',
      hotspots: [
        {
          id: 'skp',
          tag: '01 · .skp',
          label: 'Direct geometry',
          detail: 'Reads SketchUp 2021+ files directly via openskp without SketchUp installed, finding storeys, rooms, and flat CAD plans.',
        },
        {
          id: 'light',
          tag: '02 · Cycles',
          label: 'Baked global light',
          detail: 'Bakes bounced lightmaps, direct sun shadow masks, and room HDR reflection probes in headless Blender 5.3.',
        },
        {
          id: 'door',
          tag: '03 · Doors',
          label: 'Handled door leaves',
          detail: 'Finds upright door panels with handles, places the hinge on the opposite edge, and swings them open smoothly.',
        },
        {
          id: 'walk',
          tag: '04 · Web',
          label: 'Reversible walk',
          detail: '3rd- or 1st-person walker with WASD or touch stick, reversible steps, zero wall crossings, and zero falls.',
        },
      ],
    },
    pipeline: {
      eyebrow: 'HOW IT WORKS',
      title: 'Three automated stages, from raw model to browser.',
      lead: 'Every step enforces its own budget: compact models come out exact, and multi-million-triangle files simplify automatically so they still run smoothly on the web.',
      stages: [
        {
          num: '01',
          code: 'openskp + draft',
          title: 'Reads the .skp and drafts the config',
          body: 'Extracts meshes, textures, and material rules in Spanish, English, or Portuguese. Finds 3D bounds, closed rooms (≥ 3 m²), handled doors, ceiling lamps, and the most open side for the sun.',
          artifact: '<dir>/<name>.json',
          alt: 'Pixel-art illustration of a SketchUp massing model with X Y Z axes',
        },
        {
          num: '02',
          code: 'Blender 5.3 Cycles',
          title: 'Validates reachability and bakes real light',
          body: 'Checks that spawn and places are never trapped inside solids or missing a floor. Then bakes WebP lightmaps, direct sunlight masks for character shadows, and per-zone HDR probes.',
          artifact: 'lightmap.webp + probe-*.hdr',
          alt: 'Pixel-art illustration of a Cycles Cornell light box with chrome sphere and glowing sun',
        },
        {
          num: '03',
          code: 'Three.js + BVH',
          title: 'Packs GLBs and serves locally',
          body: 'Compresses meshes and textures within WebGL budgets, draws surrounding CAD floor plans flat on the stage, and serves localhost with room jumps, zoom, touch stick, and first-person mode.',
          artifact: 'scene.glb → http://localhost',
          alt: 'Pixel-art illustration of a character walking through an open doorway on a circular stage',
        },
      ],
    },
    workflow: {
      eyebrow: 'BUILT FOR NON-DEVELOPERS',
      title: 'Talk to your agent. Never memorize CLI flags.',
      lead: 'Once installed, type /render-fit (or just ask to turn a .skp into a walkable space). The skill checks for updates, installs Blender or Python if missing, and asks one clear question at a time.',
      stepsLabel: 'Real conversation with /render-fit',
      folderTitle: 'What lives in your destination folder',
      folderTree: `<folder>/
├── courtyard-house.json  # places, doors, sun, materials
├── courtyard-house/      # ready-to-walk web space
│   ├── space.json
│   ├── scene.glb
│   ├── collision.glb
│   ├── lightmap.webp
│   ├── sunlight.webp
│   └── probe-0.hdr
└── .work/courtyard-house/# intermediates and blender.log`,
      folderNote: 'Reopen any built space anytime without re-baking: your agent runs render-fit preview <folder>.',
      updateNote: 'Self-updating: checks the repo manifest on launch and asks before swapping atomically to a newer release.',
      steps: [
        {
          tab: '1. Start',
          user: '/render-fit /Users/ana/Projects/CourtyardHouse.skp',
          agent: 'Checked updates (v0.1.0 is current) and verified Blender 5.3 + Python. Which folder should hold this web space?',
          cmd: 'render-fit version --check && render-fit doctor --json',
        },
        {
          tab: '2. Draft',
          user: 'Save it in ~/Deliveries/CourtyardHouse',
          agent: 'Drafted the space: found 6 rooms, 4 doors with handles, and exterior CAD plans. Opening a quick 1-minute preview so we can review room names and sun direction.',
          cmd: 'render-fit draft CourtyardHouse.skp --out ~/Deliveries/CourtyardHouse',
        },
        {
          tab: '3. Tune',
          user: 'Rename Room 2 to "Studio" and swing the sun to late afternoon (west).',
          agent: 'Updated CourtyardHouse.json and refreshed the localhost preview. Ready to bake at full Cycles quality?',
          cmd: 'render-fit preview ~/Deliveries/CourtyardHouse/courtyard-house.json --out ~/Deliveries/CourtyardHouse',
        },
        {
          tab: '4. Full bake',
          user: 'Yes, build full quality.',
          agent: 'Full Cycles bake complete (5 min, 4.8 MB). Your walkable space is live at http://localhost:5179 — walk it with WASD or on mobile.',
          cmd: 'render-fit build ~/Deliveries/CourtyardHouse/courtyard-house.json --out ~/Deliveries/CourtyardHouse',
        },
      ],
    },
    demo: {
      eyebrow: 'LIVE 3D DEMO · REAL RENDER-FIT RUNTIME',
      title: 'Walk Atelier Solar right inside this page.',
      lead: 'This pavilion (0.9 MB) was built and baked through render-fit’s actual pipeline: Cycles lightmaps, 3 HDR reflection probes, flat CAD plan lines on the stage, and an oak door that opens as you walk up to it.',
      posterBadge: 'CYCLES-BAKED SPACE · 0.90 MB',
      launchBtn: 'Walk the 3D space',
      loadingLabel: 'Loading geometry, Cycles lightmap, and HDR probes…',
      fallbackNotice: 'WebGL is unavailable on this device. Showing the axonometric model and pavilion rooms below.',
      pauseNotice: 'Automatically paused while scrolled out of view.',
      firstPerson: 'First person',
      thirdPerson: 'Third person',
      fullscreen: 'Fullscreen',
      exitFullscreen: 'Exit fullscreen',
      placesAria: 'Jump to a room',
      placeNames: {
        'Vista aérea': 'Aerial view',
        Estudio: 'Studio',
        Galería: 'Gallery',
        Patio: 'Courtyard',
      },
      controls: [
        { keys: 'WASD / Arrows', action: 'walk' },
        { keys: 'Shift', action: 'run' },
        { keys: 'Drag', action: 'look' },
        { keys: 'Wheel / Pinch', action: 'zoom' },
      ],
    },
    install: {
      eyebrow: 'ONE-TIME SETUP',
      title: 'Pick your agent and install render-fit once.',
      lead: 'Works with Claude Code, Codex CLI, opencode, Pi, and Gemini CLI on macOS and Windows. Missing Node, uv, or Blender 5.3 are installed into your user directory without sudo or admin prompts.',
      agentAria: 'Select coding agent',
      osAria: 'Select operating system',
      noTermBadge: 'RECOMMENDED FOR NON-DEVELOPERS',
      noTermTitle: 'Paste this sentence straight into your agent chat',
      noTermBody: 'Your coding agent runs the bootstrapper for you, verifies Blender, and starts converting your file.',
      directBadge: 'DIRECT INSTALL',
      invokeLabel: 'Then, whenever you want to convert a .skp:',
      copy: 'Copy',
      copied: 'Copied ✓',
    },
    specs: {
      eyebrow: 'REAL ARCHITECTURE & LIMITS',
      title: 'What draft figures out on its own, and how heavy models fit.',
      lead: 'No black-box guesswork: deterministic geometry rules and automatic budgets tested on real architectural files up to 308 MB and 6.9 million placed triangles.',
      draftTitle: 'What draft detects automatically',
      draftHeaders: ['Feature', 'How it is found', 'What to review'],
      draftRows: [
        ['3D bounds & CAD drawings', 'Keeps standing 3D volumes; flat lines and faces outside bounds render as ground CAD plans', 'That no small detached structure was left out'],
        ['Room places', 'One per closed room ≥ 3 m² on each floor (up to 12) plus an initial aerial orbit', 'Guessed room names and camera framing'],
        ['Swinging doors', 'Thin upright leaf with a handle and free clearance on both sides', 'Doors modeled without a handle remain closed'],
        ['Sun & ceiling lamps', 'Sun aimed at the most open facade (40°); one warm lamp per roofed room', 'True north azimuth and interior lamp power'],
        ['Materials', 'Keyword matching in Spanish, English, or Portuguese (glass, metal, wood…)', 'Glass or metals given generic SketchUp names'],
      ],
      budgetTitle: 'Technical budgets & honest limits',
      budgetHeaders: ['Aspect', 'Budget / behavior'],
      budgetRows: [
        ['SketchUp versions', 'Reads .skp files from SketchUp 2021 or newer (SketchUp itself does not need to be installed).'],
        ['Heavy meshes (900k triangles)', 'Models under 900,000 placed triangles stay exact; larger ones simplify dense components and bake fine bends per vertex.'],
        ['GPU memory & download targets', '700 MB VRAM texture cap and 30 MB target for scene.glb (a typical flat takes ~5 min on M4 Pro and publishes ~4 MB).'],
        ['Static baked lighting', 'Light is fixed once baked: moving furniture or sun angle means baking again; doors keep closed-state lighting.'],
      ],
    },
    footer: {
      summary: 'render-fit — cross-platform CLI + agent-agnostic skill turning SketchUp models into walkable web pages.',
      credits: 'Typography: Geist Pixel / Sans / Mono (SIL OFL 1.1). Demo walker: Xbot mannequin (Mixamo / Three.js examples — check its terms before commercial publishing).',
      repoLink: 'View repository on GitHub',
    },
  },
};
