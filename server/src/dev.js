// Local development server: `npm run dev`
import { createApp } from './app.js';
const port = Number(process.env.PORT ?? 4000);
createApp().listen(port, () => console.log(`ITSolera API listening on http://localhost:${port}`));
