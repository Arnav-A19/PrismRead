# PrismRead

Students, researchers, and readers often highlight an entire book or paper only to feel like it didn't actually help—their key points stay buried across dozens of pages with no easy way to review them together.

PrismRead is a local-first PDF and TXT study reader built to solve that. Upload any PDF or text file, categorize highlights by custom colours, see all of your highlighted points grouped in one place, generate a summary of those points, and get your questions answered using your own Gemini API key. Everything stays inside your browser's local IndexedDB storage with no backend server, no accounts, and no cloud uploads.

## Key Features
- 100% local storage: PDFs, TXT files, highlights, custom colours, summaries, and your Gemini API key stay in your browser's IndexedDB.
- Fast large-PDF rendering: Uses `IntersectionObserver` to lazy-render only the pages near your screen so big documents stay responsive.
- Custom colour-coding: Create custom colour categories, see overlapping highlights as gradients, and remove highlights cleanly with the Eraser tool.
- Automatic folder grouping: Organizes all of your highlighted points by document and colour in the left sidebar so you can review them in one place.
- Clean folder export: Downloads a `.zip` folder containing `<Book Name> - Highlighted.pdf`, `Highlights.md` (grouped by colour with page numbers), and `Summary.md`.
- Optional AI (BYOK): Summarize documents or highlighted points and ask questions about specific colour categories using your own Gemini API key. Data only leaves your device when you actively click Summarize or Ask Gemini.

## Tech Stack
React, Vite, TypeScript, Dexie.js (IndexedDB), PDF.js, pdf-lib, JSZip

## Prerequisites
- Node.js installed on your machine
- Git installed (or download the repo as a `.zip` from GitHub)

## Quick Start (Copy & Paste)
Clone the repo and enter the folder:

git clone https://github.com/Arnav-A19/PrismRead.git
cd PrismRead

Install dependencies:

npm install

Run the app locally (development mode):

npm run dev

Then open http://localhost:5173 in your browser. Keep the terminal running in the background while using the app.

## Production Build
To create an optimized production build:

npm run build

To preview the built app locally:

npm run preview

## AI Setup (Optional)
1. Get a free Gemini API key from Google AI Studio: https://aistudio.google.com/apikey
2. Paste it into the right sidebar in PrismRead and click Save.
3. The key is stored only in your own browser's local storage.