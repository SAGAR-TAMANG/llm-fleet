# The film and the figures

`docs/figure.js` draws the home at any moment as SVG. The website plays it live, and this folder turns the same drawing into files.

- `index.jsx` is the film in the README, made with [Remotion](https://www.remotion.dev/). Compositions: `light`, `dark` (README) and `wide` (1080p).
- `stills.mjs` writes `docs/img/home.svg` and the page behind `docs/img/og.png`.
- `webp.py` turns a rendered film into the small looping picture used in the README.

Remotion is not a dependency of llm-fleet. To render, install `@remotion/cli`, `remotion`, `react` and `react-dom` in this folder, then:

```bash
npx remotion render index.jsx light light.mp4 --crf=12
uv run webp.py light.mp4 ../docs/img/film-light.webp light
```
