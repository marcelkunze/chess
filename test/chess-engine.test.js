const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { Chess, STARTING_FEN } = require('../public/chess-engine.js');

describe('ChessEngine', () => {
  it('initializes with 20 legal moves from starting position', () => {
    const game = new Chess();
    assert.equal(game.fen(), STARTING_FEN);
    assert.equal(game.legalMoves().length, 20);
    assert.equal(game.turn, 'w');
    assert.equal(game.isGameOver(), false);
  });

  it('detects Fool\'s Mate (checkmate)', () => {
    const game = new Chess();
    assert.ok(game.move('f3'));
    assert.ok(game.move('e5'));
    assert.ok(game.move('g4'));
    const mate = game.move('Qh4');
    assert.ok(mate);
    assert.equal(mate.san, 'Qh4#');
    assert.equal(game.isCheckmate(), true);
    assert.equal(game.status().result, '0-1');
    assert.equal(game.status().winner, 'b');
  });

  it('supports UCI and SAN move inputs and undo', () => {
    const game = new Chess();
    const m1 = game.move('e2e4');
    assert.equal(m1.san, 'e4');
    const m2 = game.move('c5');
    assert.equal(m2.uci, 'c7c5');
    const m3 = game.move('Nf3');
    assert.equal(m3.uci, 'g1f3');

    game.undo();
    assert.equal(game.turn, 'w');
    assert.equal(game.history.length, 2);
  });

  it('handles castling and prevents castling through check', () => {
    // White can castle both sides
    const game = new Chess('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
    const legalUcis = game.legalMoves({ verbose: true }).map((m) => m.uci);
    assert.ok(legalUcis.includes('e1g1'));
    assert.ok(legalUcis.includes('e1c1'));

    const res = game.move('O-O');
    assert.ok(res);
    assert.equal(res.uci, 'e1g1');
    assert.equal(game.get('g1').type, 'k');
    assert.equal(game.get('f1').type, 'r');

    // Black rook attacks f1 -> White cannot castle kingside
    const blocked = new Chess('5r2/8/8/8/8/8/8/R3K2R w KQ - 0 1');
    const blockedUcis = blocked.legalMoves({ verbose: true }).map((m) => m.uci);
    assert.ok(!blockedUcis.includes('e1g1'));
    assert.ok(blockedUcis.includes('e1c1'));
  });

  it('handles en passant and prevents horizontal discovered check on en passant', () => {
    const game = new Chess();
    assert.ok(game.move('e4'));
    assert.ok(game.move('a6'));
    assert.ok(game.move('e5'));
    assert.ok(game.move('d5'));
    const ep = game.move('exd6');
    assert.ok(ep);
    assert.equal(ep.enPassant, true);
    assert.equal(game.get('d5'), null);
    assert.equal(game.get('d6').type, 'p');

    // Horizontal pin: White King on a5, White pawn on d5, Black pawn on e5 (just double-pushed), Black Rook on h5
    const pinnedEp = new Chess('8/8/8/K2pP2r/8/8/8/7k w - d6 0 1');
    const ucis = pinnedEp.legalMoves({ verbose: true }).map((m) => m.uci);
    assert.ok(!ucis.includes('e5d6'), 'En passant exposing king to rook must be illegal');
  });

  it('handles pawn promotion to all 4 pieces', () => {
    const game = new Chess('8/P7/8/8/8/8/8/K6k w - - 0 1');
    const moves = game.legalMoves({ verbose: true }).filter((m) => m.fromSq === 'a7');
    assert.equal(moves.length, 4);
    const promo = game.move('a7a8n');
    assert.ok(promo);
    assert.equal(promo.san, 'a8=N');
    assert.equal(game.get('a8').type, 'n');
  });

  it('detects stalemate, insufficient material, and threefold repetition', () => {
    const stale = new Chess('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
    assert.equal(stale.isStalemate(), true);
    assert.equal(stale.isDraw(), true);

    const insuff = new Chess('8/8/8/8/8/5K2/5B2/7k w - - 0 1');
    assert.equal(insuff.isInsufficientMaterial(), true);

    const rep = new Chess();
    for (let i = 0; i < 2; i++) {
      rep.move('Nf3');
      rep.move('Nf6');
      rep.move('Ng1');
      rep.move('Ng8');
    }
    assert.equal(rep.isThreefoldRepetition(), true);
  });

  it('local AI finds a mate-in-1', () => {
    const game = new Chess('6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1');
    const best = game.bestLocalMove(2);
    assert.ok(best);
    assert.equal(best.uci, 'd1d8');
  });
});
