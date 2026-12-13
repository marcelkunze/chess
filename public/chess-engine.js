/**
 * Standard FIDE Chess Engine (UMD: works in Browser & Node.js)
 * Supports:
 * - Full legal move generation (castling, en passant, promotion, check/pin validation)
 * - Checkmate, stalemate, threefold repetition, 50-move rule, insufficient material
 * - FEN import/export
 * - UCI & SAN move parsing and formatting
 * - PGN export
 * - Built-in lightweight local AI (minimax with alpha-beta pruning & piece-square tables)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ChessEngine = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const STARTING_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];

  const PIECE_VALUES = {
    p: 100,
    n: 320,
    b: 330,
    r: 500,
    q: 900,
    k: 20000,
  };

  // Piece-square tables (from White's perspective, index 0 = a8, 63 = h1)
  const PST = {
    p: [
       0,  0,  0,  0,  0,  0,  0,  0,
      50, 50, 50, 50, 50, 50, 50, 50,
      10, 10, 20, 30, 30, 20, 10, 10,
       5,  5, 10, 25, 25, 10,  5,  5,
       0,  0,  0, 20, 20,  0,  0,  0,
       5, -5,-10,  0,  0,-10, -5,  5,
       5, 10, 10,-20,-20, 10, 10,  5,
       0,  0,  0,  0,  0,  0,  0,  0,
    ],
    n: [
      -50,-40,-30,-30,-30,-30,-40,-50,
      -40,-20,  0,  0,  0,  0,-20,-40,
      -30,  0, 10, 15, 15, 10,  0,-30,
      -30,  5, 15, 20, 20, 15,  5,-30,
      -30,  0, 15, 20, 20, 15,  0,-30,
      -30,  5, 10, 15, 15, 10,  5,-30,
      -40,-20,  0,  5,  5,  0,-20,-40,
      -50,-40,-30,-30,-30,-30,-40,-50,
    ],
    b: [
      -20,-10,-10,-10,-10,-10,-10,-20,
      -10,  0,  0,  0,  0,  0,  0,-10,
      -10,  0,  5, 10, 10,  5,  0,-10,
      -10,  5,  5, 10, 10,  5,  5,-10,
      -10,  0, 10, 10, 10, 10,  0,-10,
      -10, 10, 10, 10, 10, 10, 10,-10,
      -10,  5,  0,  0,  0,  0,  5,-10,
      -20,-10,-10,-10,-10,-10,-10,-20,
    ],
    r: [
       0,  0,  0,  0,  0,  0,  0,  0,
       5, 10, 10, 10, 10, 10, 10,  5,
      -5,  0,  0,  0,  0,  0,  0, -5,
      -5,  0,  0,  0,  0,  0,  0, -5,
      -5,  0,  0,  0,  0,  0,  0, -5,
      -5,  0,  0,  0,  0,  0,  0, -5,
      -5,  0,  0,  0,  0,  0,  0, -5,
       0,  0,  0,  5,  5,  0,  0,  0,
    ],
    q: [
      -20,-10,-10, -5, -5,-10,-10,-20,
      -10,  0,  0,  0,  0,  0,  0,-10,
      -10,  0,  5,  5,  5,  5,  0,-10,
       -5,  0,  5,  5,  5,  5,  0, -5,
        0,  0,  5,  5,  5,  5,  0, -5,
      -10,  5,  5,  5,  5,  5,  0,-10,
      -10,  0,  5,  0,  0,  0,  0,-10,
      -20,-10,-10, -5, -5,-10,-10,-20,
    ],
    k: [
      -30,-40,-40,-50,-50,-40,-40,-30,
      -30,-40,-40,-50,-50,-40,-40,-30,
      -30,-40,-40,-50,-50,-40,-40,-30,
      -30,-40,-40,-50,-50,-40,-40,-30,
      -20,-30,-30,-40,-40,-30,-30,-20,
      -10,-20,-20,-20,-20,-20,-20,-10,
       20, 20,  0,  0,  0,  0, 20, 20,
       20, 30, 10,  0,  0, 10, 30, 20,
    ],
  };

  function squareToIndex(sq) {
    if (!sq || sq.length !== 2) return -1;
    const file = sq.charCodeAt(0) - 97;
    const rank = 8 - parseInt(sq[1], 10);
    if (file < 0 || file > 7 || rank < 0 || rank > 7 || Number.isNaN(rank)) return -1;
    return rank * 8 + file;
  }

  function indexToSquare(idx) {
    const rank = Math.floor(idx / 8);
    const file = idx % 8;
    return FILES[file] + (8 - rank);
  }

  function opposite(color) {
    return color === 'w' ? 'b' : 'w';
  }

  class Chess {
    constructor(fen = STARTING_FEN) {
      this.load(fen);
    }

    reset() {
      this.load(STARTING_FEN);
    }

    load(fen) {
      const parts = fen.trim().split(/\s+/);
      if (parts.length < 4) {
        throw new Error('Invalid FEN: fewer than 4 fields');
      }

      const [placement, turn, castling, ep, halfmove = '0', fullmove = '1'] = parts;
      const rows = placement.split('/');
      if (rows.length !== 8) {
        throw new Error('Invalid FEN: must have 8 ranks');
      }

      this.board = new Array(64).fill(null);
      for (let r = 0; r < 8; r++) {
        let c = 0;
        for (const ch of rows[r]) {
          if (ch >= '1' && ch <= '8') {
            c += parseInt(ch, 10);
          } else {
            const lower = ch.toLowerCase();
            if (!'pnbrqk'.includes(lower)) {
              throw new Error(`Invalid FEN piece: ${ch}`);
            }
            const color = ch === lower ? 'b' : 'w';
            this.board[r * 8 + c] = { type: lower, color };
            c++;
          }
        }
        if (c !== 8) {
          throw new Error(`Invalid FEN: rank ${8 - r} has ${c} files`);
        }
      }

      this.turn = turn === 'b' ? 'b' : 'w';
      this.castling = {
        wK: castling.includes('K'),
        wQ: castling.includes('Q'),
        bK: castling.includes('k'),
        bQ: castling.includes('q'),
      };
      this.epSquare = ep === '-' ? -1 : squareToIndex(ep);
      this.halfmoveClock = parseInt(halfmove, 10) || 0;
      this.fullmoveNumber = parseInt(fullmove, 10) || 1;
      this.history = [];
      this.positionCounts = new Map();
      this._recordPosition();
    }

    clone() {
      const copy = new Chess(this.fen());
      copy.history = this.history.map((h) => ({ ...h }));
      copy.positionCounts = new Map(this.positionCounts);
      return copy;
    }

    _positionKey() {
      let key = '';
      for (let i = 0; i < 64; i++) {
        const p = this.board[i];
        key += p ? (p.color === 'w' ? p.type.toUpperCase() : p.type) : '.';
      }
      const c =
        (this.castling.wK ? 'K' : '') +
        (this.castling.wQ ? 'Q' : '') +
        (this.castling.bK ? 'k' : '') +
        (this.castling.bQ ? 'q' : '');
      const ep = this.epSquare >= 0 ? indexToSquare(this.epSquare) : '-';
      return `${key}|${this.turn}|${c || '-'}|${ep}`;
    }

    _recordPosition() {
      const key = this._positionKey();
      this.positionCounts.set(key, (this.positionCounts.get(key) || 0) + 1);
    }

    _unrecordPosition() {
      const key = this._positionKey();
      const count = (this.positionCounts.get(key) || 1) - 1;
      if (count <= 0) this.positionCounts.delete(key);
      else this.positionCounts.set(key, count);
    }

    fen() {
      const ranks = [];
      for (let r = 0; r < 8; r++) {
        let row = '';
        let empty = 0;
        for (let c = 0; c < 8; c++) {
          const p = this.board[r * 8 + c];
          if (!p) {
            empty++;
          } else {
            if (empty > 0) {
              row += empty;
              empty = 0;
            }
            row += p.color === 'w' ? p.type.toUpperCase() : p.type;
          }
        }
        if (empty > 0) row += empty;
        ranks.push(row);
      }

      const castlingStr =
        (this.castling.wK ? 'K' : '') +
        (this.castling.wQ ? 'Q' : '') +
        (this.castling.bK ? 'k' : '') +
        (this.castling.bQ ? 'q' : '') || '-';
      const epStr = this.epSquare >= 0 ? indexToSquare(this.epSquare) : '-';
      return `${ranks.join('/')} ${this.turn} ${castlingStr} ${epStr} ${this.halfmoveClock} ${this.fullmoveNumber}`;
    }

    get(sq) {
      const idx = typeof sq === 'number' ? sq : squareToIndex(sq);
      if (idx < 0 || idx > 63) return null;
      return this.board[idx] ? { ...this.board[idx] } : null;
    }

    findKing(color) {
      for (let i = 0; i < 64; i++) {
        const p = this.board[i];
        if (p && p.color === color && p.type === 'k') return i;
      }
      return -1;
    }

    isSquareAttacked(idx, byColor) {
      const r = Math.floor(idx / 8);
      const c = idx % 8;

      // Pawn attacks
      const pawnDir = byColor === 'w' ? 1 : -1;
      const pr = r + pawnDir;
      if (pr >= 0 && pr < 8) {
        if (c > 0) {
          const p = this.board[pr * 8 + (c - 1)];
          if (p && p.color === byColor && p.type === 'p') return true;
        }
        if (c < 7) {
          const p = this.board[pr * 8 + (c + 1)];
          if (p && p.color === byColor && p.type === 'p') return true;
        }
      }

      // Knight attacks
      const knightOffsets = [
        [-2, -1], [-2, 1], [-1, -2], [-1, 2],
        [1, -2], [1, 2], [2, -1], [2, 1],
      ];
      for (const [dr, dc] of knightOffsets) {
        const nr = r + dr;
        const nc = c + dc;
        if (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
          const p = this.board[nr * 8 + nc];
          if (p && p.color === byColor && p.type === 'n') return true;
        }
      }

      // King attacks
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (dr === 0 && dc === 0) continue;
          const nr = r + dr;
          const nc = c + dc;
          if (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
            const p = this.board[nr * 8 + nc];
            if (p && p.color === byColor && p.type === 'k') return true;
          }
        }
      }

      // Orthogonal sliders (rook / queen)
      const orthoDirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
      for (const [dr, dc] of orthoDirs) {
        let nr = r + dr;
        let nc = c + dc;
        while (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
          const p = this.board[nr * 8 + nc];
          if (p) {
            if (p.color === byColor && (p.type === 'r' || p.type === 'q')) return true;
            break;
          }
          nr += dr;
          nc += dc;
        }
      }

      // Diagonal sliders (bishop / queen)
      const diagDirs = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
      for (const [dr, dc] of diagDirs) {
        let nr = r + dr;
        let nc = c + dc;
        while (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
          const p = this.board[nr * 8 + nc];
          if (p) {
            if (p.color === byColor && (p.type === 'b' || p.type === 'q')) return true;
            break;
          }
          nr += dr;
          nc += dc;
        }
      }

      return false;
    }

    inCheck(color = this.turn) {
      const kingIdx = this.findKing(color);
      if (kingIdx < 0) return false;
      return this.isSquareAttacked(kingIdx, opposite(color));
    }

    _generatePseudoLegalMoves(color = this.turn) {
      const moves = [];
      const enemy = opposite(color);

      for (let i = 0; i < 64; i++) {
        const piece = this.board[i];
        if (!piece || piece.color !== color) continue;
        const r = Math.floor(i / 8);
        const c = i % 8;

        if (piece.type === 'p') {
          const dir = color === 'w' ? -1 : 1;
          const startRank = color === 'w' ? 6 : 1;
          const promoRank = color === 'w' ? 0 : 7;

          // Single push
          const oneStep = (r + dir) * 8 + c;
          if (r + dir >= 0 && r + dir < 8 && !this.board[oneStep]) {
            if (r + dir === promoRank) {
              for (const promo of ['q', 'r', 'b', 'n']) {
                moves.push({ from: i, to: oneStep, piece: 'p', color, promotion: promo });
              }
            } else {
              moves.push({ from: i, to: oneStep, piece: 'p', color });
              // Double push
              const twoStep = (r + dir * 2) * 8 + c;
              if (r === startRank && !this.board[twoStep]) {
                moves.push({ from: i, to: twoStep, piece: 'p', color, doublePush: true });
              }
            }
          }

          // Captures & en passant
          for (const dc of [-1, 1]) {
            const nc = c + dc;
            const nr = r + dir;
            if (nc < 0 || nc > 7 || nr < 0 || nr > 7) continue;
            const targetIdx = nr * 8 + nc;
            const target = this.board[targetIdx];
            if (target && target.color === enemy) {
              if (nr === promoRank) {
                for (const promo of ['q', 'r', 'b', 'n']) {
                  moves.push({
                    from: i,
                    to: targetIdx,
                    piece: 'p',
                    color,
                    captured: target.type,
                    promotion: promo,
                  });
                }
              } else {
                moves.push({ from: i, to: targetIdx, piece: 'p', color, captured: target.type });
              }
            } else if (targetIdx === this.epSquare) {
              moves.push({
                from: i,
                to: targetIdx,
                piece: 'p',
                color,
                captured: 'p',
                enPassant: true,
              });
            }
          }
        } else if (piece.type === 'n') {
          const offsets = [
            [-2, -1], [-2, 1], [-1, -2], [-1, 2],
            [1, -2], [1, 2], [2, -1], [2, 1],
          ];
          for (const [dr, dc] of offsets) {
            const nr = r + dr;
            const nc = c + dc;
            if (nr < 0 || nr > 7 || nc < 0 || nc > 7) continue;
            const to = nr * 8 + nc;
            const target = this.board[to];
            if (!target || target.color === enemy) {
              moves.push({ from: i, to, piece: 'n', color, captured: target ? target.type : null });
            }
          }
        } else if (piece.type === 'b' || piece.type === 'r' || piece.type === 'q') {
          const dirs = [];
          if (piece.type === 'b' || piece.type === 'q') dirs.push([-1, -1], [-1, 1], [1, -1], [1, 1]);
          if (piece.type === 'r' || piece.type === 'q') dirs.push([-1, 0], [1, 0], [0, -1], [0, 1]);
          for (const [dr, dc] of dirs) {
            let nr = r + dr;
            let nc = c + dc;
            while (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
              const to = nr * 8 + nc;
              const target = this.board[to];
              if (!target) {
                moves.push({ from: i, to, piece: piece.type, color });
              } else {
                if (target.color === enemy) {
                  moves.push({ from: i, to, piece: piece.type, color, captured: target.type });
                }
                break;
              }
              nr += dr;
              nc += dc;
            }
          }
        } else if (piece.type === 'k') {
          for (let dr = -1; dr <= 1; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
              if (dr === 0 && dc === 0) continue;
              const nr = r + dr;
              const nc = c + dc;
              if (nr < 0 || nr > 7 || nc < 0 || nc > 7) continue;
              const to = nr * 8 + nc;
              const target = this.board[to];
              if (!target || target.color === enemy) {
                moves.push({ from: i, to, piece: 'k', color, captured: target ? target.type : null });
              }
            }
          }

          // Castling
          if (color === 'w' && i === 60) {
            if (
              this.castling.wK &&
              !this.board[61] &&
              !this.board[62] &&
              this.board[63] &&
              this.board[63].type === 'r' &&
              this.board[63].color === 'w' &&
              !this.isSquareAttacked(60, 'b') &&
              !this.isSquareAttacked(61, 'b') &&
              !this.isSquareAttacked(62, 'b')
            ) {
              moves.push({ from: 60, to: 62, piece: 'k', color: 'w', castling: 'K' });
            }
            if (
              this.castling.wQ &&
              !this.board[59] &&
              !this.board[58] &&
              !this.board[57] &&
              this.board[56] &&
              this.board[56].type === 'r' &&
              this.board[56].color === 'w' &&
              !this.isSquareAttacked(60, 'b') &&
              !this.isSquareAttacked(59, 'b') &&
              !this.isSquareAttacked(58, 'b')
            ) {
              moves.push({ from: 60, to: 58, piece: 'k', color: 'w', castling: 'Q' });
            }
          } else if (color === 'b' && i === 4) {
            if (
              this.castling.bK &&
              !this.board[5] &&
              !this.board[6] &&
              this.board[7] &&
              this.board[7].type === 'r' &&
              this.board[7].color === 'b' &&
              !this.isSquareAttacked(4, 'w') &&
              !this.isSquareAttacked(5, 'w') &&
              !this.isSquareAttacked(6, 'w')
            ) {
              moves.push({ from: 4, to: 6, piece: 'k', color: 'b', castling: 'k' });
            }
            if (
              this.castling.bQ &&
              !this.board[3] &&
              !this.board[2] &&
              !this.board[1] &&
              this.board[0] &&
              this.board[0].type === 'r' &&
              this.board[0].color === 'b' &&
              !this.isSquareAttacked(4, 'w') &&
              !this.isSquareAttacked(3, 'w') &&
              !this.isSquareAttacked(2, 'w')
            ) {
              moves.push({ from: 4, to: 2, piece: 'k', color: 'b', castling: 'q' });
            }
          }
        }
      }

      return moves;
    }

    _applyRawMove(move) {
      const undo = {
        move,
        capturedPiece: this.board[move.to],
        epCapturedIdx: -1,
        epCapturedPiece: null,
        castling: { ...this.castling },
        epSquare: this.epSquare,
        halfmoveClock: this.halfmoveClock,
        fullmoveNumber: this.fullmoveNumber,
        turn: this.turn,
      };

      const movingPiece = this.board[move.from];
      this.board[move.from] = null;

      if (move.enPassant) {
        const dir = move.color === 'w' ? 1 : -1;
        undo.epCapturedIdx = move.to + dir * 8;
        undo.epCapturedPiece = this.board[undo.epCapturedIdx];
        this.board[undo.epCapturedIdx] = null;
      }

      this.board[move.to] = move.promotion
        ? { type: move.promotion, color: move.color }
        : movingPiece;

      if (move.castling === 'K') {
        this.board[61] = this.board[63];
        this.board[63] = null;
      } else if (move.castling === 'Q') {
        this.board[59] = this.board[56];
        this.board[56] = null;
      } else if (move.castling === 'k') {
        this.board[5] = this.board[7];
        this.board[7] = null;
      } else if (move.castling === 'q') {
        this.board[3] = this.board[0];
        this.board[0] = null;
      }

      // Update castling rights
      if (move.from === 60 || move.to === 60) {
        this.castling.wK = false;
        this.castling.wQ = false;
      }
      if (move.from === 4 || move.to === 4) {
        this.castling.bK = false;
        this.castling.bQ = false;
      }
      if (move.from === 63 || move.to === 63) this.castling.wK = false;
      if (move.from === 56 || move.to === 56) this.castling.wQ = false;
      if (move.from === 7 || move.to === 7) this.castling.bK = false;
      if (move.from === 0 || move.to === 0) this.castling.bQ = false;

      // Update en passant square
      if (move.doublePush) {
        this.epSquare = (move.from + move.to) / 2;
      } else {
        this.epSquare = -1;
      }

      // Update clocks
      if (move.piece === 'p' || move.captured) {
        this.halfmoveClock = 0;
      } else {
        this.halfmoveClock++;
      }

      if (this.turn === 'b') {
        this.fullmoveNumber++;
      }
      this.turn = opposite(this.turn);
      return undo;
    }

    _undoRawMove(undo) {
      const { move } = undo;
      this.turn = undo.turn;
      this.castling = undo.castling;
      this.epSquare = undo.epSquare;
      this.halfmoveClock = undo.halfmoveClock;
      this.fullmoveNumber = undo.fullmoveNumber;

      this.board[move.from] = { type: move.piece, color: move.color };
      this.board[move.to] = undo.capturedPiece;

      if (move.enPassant && undo.epCapturedIdx >= 0) {
        this.board[undo.epCapturedIdx] = undo.epCapturedPiece;
      }

      if (move.castling === 'K') {
        this.board[63] = this.board[61];
        this.board[61] = null;
      } else if (move.castling === 'Q') {
        this.board[56] = this.board[59];
        this.board[59] = null;
      } else if (move.castling === 'k') {
        this.board[7] = this.board[5];
        this.board[5] = null;
      } else if (move.castling === 'q') {
        this.board[0] = this.board[3];
        this.board[3] = null;
      }
    }

    legalMoves(options = {}) {
      const pseudo = this._generatePseudoLegalMoves(this.turn);
      const legal = [];
      const filterFrom = options.square ? squareToIndex(options.square) : -1;

      for (const m of pseudo) {
        if (filterFrom >= 0 && m.from !== filterFrom) continue;
        const undo = this._applyRawMove(m);
        const kingInCheck = this.inCheck(m.color);
        this._undoRawMove(undo);
        if (!kingInCheck) {
          legal.push(m);
        }
      }

      if (options.verbose) {
        return legal.map((m) => this._formatMoveObject(m, legal));
      }
      return legal;
    }

    _formatMoveObject(move, allLegalMoves) {
      const fromSq = indexToSquare(move.from);
      const toSq = indexToSquare(move.to);
      const uci = fromSq + toSq + (move.promotion || '');
      const san = this._moveToSan(move, allLegalMoves);
      return {
        ...move,
        fromSq,
        toSq,
        uci,
        san,
      };
    }

    _moveToSan(move, allLegalMoves) {
      let san = '';
      if (move.castling === 'K' || move.castling === 'k') {
        san = 'O-O';
      } else if (move.castling === 'Q' || move.castling === 'q') {
        san = 'O-O-O';
      } else {
        const fromSq = indexToSquare(move.from);
        const toSq = indexToSquare(move.to);
        if (move.piece === 'p') {
          if (move.captured) {
            san += fromSq[0] + 'x';
          }
          san += toSq;
          if (move.promotion) {
            san += '=' + move.promotion.toUpperCase();
          }
        } else {
          san += move.piece.toUpperCase();
          // Disambiguation
          const peers = allLegalMoves.filter(
            (m) => m.piece === move.piece && m.to === move.to && m.from !== move.from
          );
          if (peers.length > 0) {
            const sameFile = peers.some((m) => m.from % 8 === move.from % 8);
            const sameRank = peers.some((m) => Math.floor(m.from / 8) === Math.floor(move.from / 8));
            if (!sameFile) {
              san += fromSq[0];
            } else if (!sameRank) {
              san += fromSq[1];
            } else {
              san += fromSq;
            }
          }
          if (move.captured) san += 'x';
          san += toSq;
        }
      }

      // Check or checkmate suffix
      const undo = this._applyRawMove(move);
      const oppInCheck = this.inCheck(this.turn);
      if (oppInCheck) {
        const oppMoves = this.legalMoves();
        san += oppMoves.length === 0 ? '#' : '+';
      }
      this._undoRawMove(undo);
      return san;
    }

    /**
     * Make a move given a UCI string ('e2e4', 'e7e8q'), SAN string ('Nf3', 'O-O'),
     * or move object ({ from: 'e2', to: 'e4', promotion: 'q' }).
     * Returns formatted move object or null if illegal.
     */
    move(input) {
      const legal = this.legalMoves();
      const verbose = legal.map((m) => this._formatMoveObject(m, legal));
      let chosen = null;

      if (typeof input === 'string') {
        const cleaned = input.trim();
        const uciCandidate = cleaned.toLowerCase().replace(/[^a-h1-8qrbn]/g, '');
        // Try exact SAN match first
        chosen = verbose.find((m) => m.san === cleaned);
        // Try SAN ignoring check/mate symbols and x
        if (!chosen) {
          const stripSan = (s) => s.replace(/[+#!?]/g, '').replace(/0/g, 'O');
          const target = stripSan(cleaned);
          chosen = verbose.find((m) => stripSan(m.san) === target);
        }
        // Try UCI match
        if (!chosen && (uciCandidate.length === 4 || uciCandidate.length === 5)) {
          chosen = verbose.find((m) => m.uci === uciCandidate);
          // Default promotion to queen if omitted
          if (!chosen && uciCandidate.length === 4) {
            chosen = verbose.find((m) => m.uci === uciCandidate + 'q');
          }
        }
      } else if (input && typeof input === 'object') {
        const fromIdx = typeof input.from === 'number' ? input.from : squareToIndex(input.from);
        const toIdx = typeof input.to === 'number' ? input.to : squareToIndex(input.to);
        const promo = input.promotion ? input.promotion.toLowerCase() : undefined;
        chosen = verbose.find(
          (m) => m.from === fromIdx && m.to === toIdx && (!m.promotion || m.promotion === (promo || 'q'))
        );
      }

      if (!chosen) return null;

      const undo = this._applyRawMove(chosen);
      this._recordPosition();
      const record = { ...chosen, undo, fenAfter: this.fen() };
      this.history.push(record);
      return chosen;
    }

    undo() {
      if (this.history.length === 0) return null;
      this._unrecordPosition();
      const last = this.history.pop();
      this._undoRawMove(last.undo);
      return last;
    }

    isCheckmate() {
      return this.inCheck() && this.legalMoves().length === 0;
    }

    isStalemate() {
      return !this.inCheck() && this.legalMoves().length === 0;
    }

    isThreefoldRepetition() {
      const key = this._positionKey();
      return (this.positionCounts.get(key) || 0) >= 3;
    }

    isFiftyMoveDraw() {
      return this.halfmoveClock >= 100;
    }

    isInsufficientMaterial() {
      const pieces = [];
      for (let i = 0; i < 64; i++) {
        const p = this.board[i];
        if (p && p.type !== 'k') {
          pieces.push({ ...p, sqColor: (Math.floor(i / 8) + (i % 8)) % 2 });
        }
      }
      if (pieces.length === 0) return true; // K vs K
      if (pieces.length === 1 && (pieces[0].type === 'n' || pieces[0].type === 'b')) return true; // K+B/N vs K
      if (
        pieces.length === 2 &&
        pieces[0].type === 'b' &&
        pieces[1].type === 'b' &&
        pieces[0].color !== pieces[1].color &&
        pieces[0].sqColor === pieces[1].sqColor
      ) {
        return true; // K+B vs K+B same color
      }
      return false;
    }

    isDraw() {
      return (
        this.isStalemate() ||
        this.isThreefoldRepetition() ||
        this.isFiftyMoveDraw() ||
        this.isInsufficientMaterial()
      );
    }

    isGameOver() {
      return this.isCheckmate() || this.isDraw();
    }

    status() {
      if (this.isCheckmate()) {
        const winner = opposite(this.turn);
        return {
          over: true,
          result: winner === 'w' ? '1-0' : '0-1',
          winner,
          reason: 'Checkmate',
        };
      }
      if (this.isStalemate()) {
        return { over: true, result: '1/2-1/2', winner: null, reason: 'Stalemate' };
      }
      if (this.isThreefoldRepetition()) {
        return { over: true, result: '1/2-1/2', winner: null, reason: 'Threefold repetition' };
      }
      if (this.isFiftyMoveDraw()) {
        return { over: true, result: '1/2-1/2', winner: null, reason: '50-move rule' };
      }
      if (this.isInsufficientMaterial()) {
        return { over: true, result: '1/2-1/2', winner: null, reason: 'Insufficient material' };
      }
      return {
        over: false,
        result: '*',
        winner: null,
        reason: this.inCheck() ? 'Check' : 'Playing',
      };
    }

    capturedPieces() {
      const startCounts = { p: 8, n: 2, b: 2, r: 2, q: 1 };
      const current = { w: { p: 0, n: 0, b: 0, r: 0, q: 0 }, b: { p: 0, n: 0, b: 0, r: 0, q: 0 } };
      for (let i = 0; i < 64; i++) {
        const p = this.board[i];
        if (p && p.type !== 'k') {
          current[p.color][p.type]++;
        }
      }
      // Pieces captured BY white are missing black pieces, and vice versa
      const byWhite = [];
      const byBlack = [];
      for (const type of ['q', 'r', 'b', 'n', 'p']) {
        const missingBlack = Math.max(0, startCounts[type] - current.b[type]);
        const missingWhite = Math.max(0, startCounts[type] - current.w[type]);
        for (let i = 0; i < missingBlack; i++) byWhite.push(type);
        for (let i = 0; i < missingWhite; i++) byBlack.push(type);
      }
      const wMat = Object.entries(current.w).reduce((sum, [t, c]) => sum + PIECE_VALUES[t] * c, 0);
      const bMat = Object.entries(current.b).reduce((sum, [t, c]) => sum + PIECE_VALUES[t] * c, 0);
      return {
        byWhite,
        byBlack,
        advantage: Math.round((wMat - bMat) / 100),
      };
    }

    pgn(headers = {}) {
      const st = this.status();
      const meta = {
        Event: headers.Event || 'LLM Chess Arena',
        Date: headers.Date || new Date().toISOString().slice(0, 10).replace(/-/g, '.'),
        White: headers.White || 'White',
        Black: headers.Black || 'Black',
        Result: st.result,
      };
      const headerLines = Object.entries(meta).map(([k, v]) => `[${k} "${v}"]`);
      const moves = [];
      for (let i = 0; i < this.history.length; i++) {
        if (i % 2 === 0) {
          moves.push(`${Math.floor(i / 2) + 1}. ${this.history[i].san}`);
        } else {
          moves.push(this.history[i].san);
        }
      }
      moves.push(st.result);
      return headerLines.join('\n') + '\n\n' + moves.join(' ');
    }

    // --- Built-in Local AI (Alpha-Beta Minimax) ---

    evaluate() {
      let score = 0;
      for (let i = 0; i < 64; i++) {
        const p = this.board[i];
        if (!p) continue;
        const pstIdx = p.color === 'w' ? i : (7 - Math.floor(i / 8)) * 8 + (i % 8);
        const val = PIECE_VALUES[p.type] + (PST[p.type] ? PST[p.type][pstIdx] : 0);
        score += p.color === 'w' ? val : -val;
      }
      return score;
    }

    bestLocalMove(depth = 2) {
      const legal = this.legalMoves();
      if (legal.length === 0) return null;
      if (depth <= 0) {
        const pick = legal[Math.floor(Math.random() * legal.length)];
        return this._formatMoveObject(pick, legal);
      }

      // Order captures/promotions first for better alpha-beta pruning
      const ordered = [...legal].sort((a, b) => {
        const scoreA = (a.captured ? PIECE_VALUES[a.captured] : 0) + (a.promotion ? 800 : 0);
        const scoreB = (b.captured ? PIECE_VALUES[b.captured] : 0) + (b.promotion ? 800 : 0);
        return scoreB - scoreA;
      });

      const maximizing = this.turn === 'w';
      let bestScore = maximizing ? -Infinity : Infinity;
      let bestMoves = [];

      const search = (d, alpha, beta, isMax) => {
        const moves = this.legalMoves();
        if (moves.length === 0) {
          if (this.inCheck()) return isMax ? -100000 - d : 100000 + d;
          return 0;
        }
        if (d === 0) return this.evaluate();

        moves.sort((a, b) => (b.captured ? 1 : 0) - (a.captured ? 1 : 0));

        if (isMax) {
          let val = -Infinity;
          for (const m of moves) {
            const u = this._applyRawMove(m);
            val = Math.max(val, search(d - 1, alpha, beta, false));
            this._undoRawMove(u);
            alpha = Math.max(alpha, val);
            if (alpha >= beta) break;
          }
          return val;
        } else {
          let val = Infinity;
          for (const m of moves) {
            const u = this._applyRawMove(m);
            val = Math.min(val, search(d - 1, alpha, beta, true));
            this._undoRawMove(u);
            beta = Math.min(beta, val);
            if (alpha >= beta) break;
          }
          return val;
        }
      };

      for (const m of ordered) {
        const u = this._applyRawMove(m);
        const val = search(depth - 1, -Infinity, Infinity, !maximizing);
        this._undoRawMove(u);

        if (maximizing) {
          if (val > bestScore) {
            bestScore = val;
            bestMoves = [m];
          } else if (val === bestScore) {
            bestMoves.push(m);
          }
        } else {
          if (val < bestScore) {
            bestScore = val;
            bestMoves = [m];
          } else if (val === bestScore) {
            bestMoves.push(m);
          }
        }
      }

      const chosen = bestMoves[Math.floor(Math.random() * bestMoves.length)];
      return this._formatMoveObject(chosen, legal);
    }
  }

  return {
    Chess,
    STARTING_FEN,
    FILES,
    squareToIndex,
    indexToSquare,
  };
});
