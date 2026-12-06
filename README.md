# Pulisci Audio

Un programma gratuito di [FreeShelf](https://freeshelf-it.github.io/) per **togliere il rumore di fondo dalla voce**: vocali WhatsApp, lezioni registrate, riunioni, podcast e video del telefono.

**Usalo qui: https://freeshelf-it.github.io/pulisci-audio/**

- **Rumore di fondo**: traffico, vento, ventilatore, brusio. Quattro livelli: Spento, Delicata, Normale, Forte.
- **Rimbombo e colpi al microfono**: via i bassi inutili.
- **Ronzio elettrico**: il «mmmm» a 50 Hz di cavi e prese.
- **Volume uniforme**: voce sempre allo stesso volume, a −16 LUFS come i podcast, senza picchi.
- **Pause lunghe accorciate**: per lezioni e riunioni più scorrevoli.
- **Prima e dopo**: mentre ascolti passi da uno all'altro nello stesso punto e vedi le due forme d'onda.
- **Scarichi** in MP3, M4A o WAV. Per i video (MP4, MOV, WebM) cambi solo l'audio: il video resta identico, senza perdere qualità.

Tutto succede nel browser: il file non viene caricato da nessuna parte. Nessun account, nessun cookie. Contiamo solo visite e utilizzi in forma anonima.

## Come funziona dentro
- `pulizia.js` – Web Worker con la catena: filtri anti-ronzio e passa-alto, [RNNoise](https://github.com/xiph/rnnoise) (rete neurale per la riduzione del rumore, tramite [rnnoise-wasm](https://github.com/shiguredo/rnnoise-wasm)), compressore, misura della loudness ITU-R BS.1770, limitatore, accorciamento delle pause
- `index.html` – interfaccia, ascolto prima/dopo, esportazione con [Mediabunny](https://github.com/Vanilagy/mediabunny) (MP3 con LAME)

Licenze in `vendor/LICENZE.txt`. Codice sotto licenza MIT.
