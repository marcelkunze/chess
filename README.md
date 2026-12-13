# LLM Chess Arena

A graphical standard FIDE chess application where you can play against—or pit against each other—LLMs such as **OpenAI**, **xAI (Grok)**, **Anthropic (Claude)**, **Google Gemini**, **OpenRouter**, **Ollama (local)**, or any **OpenAI-compatible endpoint**, plus built-in local bots.

## Quick Start

```bash
npm start
```

Then open [http://localhost:3456](http://localhost:3456) in your browser.

## Linking LLM Players

You can configure API keys in either of two ways:

1. **In the UI**: Select any LLM provider for White and/or Black in the left sidebar, pick or type a model name, and paste your API key.
2. **Via `.env` file** (recommended for convenience):
   ```bash
   cp .env.example .env
   ```
   Fill in `OPENAI_API_KEY`, `XAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, or `OPENROUTER_API_KEY` and restart `npm start`. Keys stay on the local Node.js server and are never sent to the browser.

## Features

- **Standard FIDE Chess Rules**: Full legal move validation, castling, en passant, pawn promotion picker, check/checkmate/stalemate, threefold repetition, 50-move rule, and insufficient material draw detection.
- **Interactive Graphical Board**: Crisp SVG Staunton pieces, click-to-move and drag-and-drop, legal move indicators, check highlights, board flip, and 3 board themes (Walnut, Emerald, Slate).
- **Flexible Matchups**: Human vs Human, Human vs Local Bot, Human vs LLM, or LLM vs LLM (with Pause/Resume and Step Move controls).
- **Automatic Illegal-Move Recovery**: If an LLM outputs an illegal move, the server automatically retries with corrective feedback listing the exact legal moves.
- **Commentary & Export**: Live LLM reasoning/latency feed, SAN move history, FEN import/export, and PGN export.

## Running Tests

```bash
npm test
```
