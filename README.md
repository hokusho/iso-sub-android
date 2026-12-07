# ISO SUB Android (APK 100% Offline)

Versao Android do ISO SUB projetada para celulares potentes ARM64 (como Motorola Razr 70 Ultra e Infinix GT 50 Pro), rodando 100% direto no celular sem precisar de PC nem chaves de API.

## Recursos incluidos

- **100% Offline e sem token:** `whisper.cpp` compilado nativamente em C++ ARM64 com **DTW** (`ggml-large-v3-turbo-q5_0.bin` ou `ggml-small-q5_1.bin`), baixado uma unica vez dentro do app para manter o `.apk` leve (~15-20 MB).
- **Dois modos na entrada:** **Video Pronto** (apenas legendar) ou **Video Bruto** (cortar pausas automaticamente + legendar).
- **Corte de pausas nativo:** filtro de banda de voz (`180Hz-3600Hz`) com calibracao automatica de volume + preview em tempo real **Com Cortes | Original**.
- **Trilha Sonora integrada:** musica de fundo da galeria com volume separado da voz, inicio personalizado, loop e fade in/out.
- **Legendas 1:1 WYSIWYG:** Regra do Balde (1 ou 2 linhas), presets (incluindo **Caixa Destaque** com cor isolada), paleta 6x6, contorno, sombra, espacamento anti-sobreposicao e ajuste fino de sincronia (`-500ms` a `+500ms`).
- **Exportacao na GPU do celular:** usa **Android Media3 Transformer + CanvasOverlay** salvando MP4 direto na Galeria (`Movies/ISO-SUB`) e tambem exporta `.SRT`.

## Como gerar o `.apk` de graca no GitHub Actions (0 GB no PC)

1. Crie um repositorio novo (pode ser privado) no GitHub chamado `iso-sub-android`.
2. Suba o conteudo desta pasta `iso-sub-android` para esse repositorio:
   ```bash
   cd iso-sub-android
   git init
   git add .
   git commit -m "ISO SUB Android v1"
   git branch -M main
   git remote add origin https://github.com/SEU-USUARIO/iso-sub-android.git
   git push -u origin main
   ```
3. No GitHub, abra a aba **Actions**, clique em **Build ISO SUB Android APK** (ele ja dispara automaticamente no push, ou clique em **Run workflow**).
4. Aguarde ~3 a 5 minutos. Ao finalizar, baixe o arquivo **`ISO-SUB-Android-APK`** em **Artifacts**, descompacte e instale o `.apk` no celular.
5. Ao abrir o app no celular pela primeira vez, toque em **Modelo Whisper** no topo e toque em **Baixar Large v3 Turbo Q5** (download unico de ~574 MB; depois funciona 100% offline).
