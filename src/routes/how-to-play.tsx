import { useNavigate } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { useAudio } from "@/hooks/useAudio";
import { Button } from "@/components/ui/button";

export default function HowToPlayPage() {
  const navigate = useNavigate();
  const { playSFX } = useAudio();

  return (
    <div className="max-w-[480px] mx-auto px-6 py-6 pb-24 flex flex-col gap-5">
      <Button
        variant="ghost"
        size="sm"
        onClick={() => {
          playSFX("tap");
          navigate({ to: "/" });
        }}
        className="self-start"
      >
        <ArrowLeft size={16} />
        Back
      </Button>

      <h2 className="font-mono text-2xl font-bold text-foreground">
        How to Play
      </h2>

      <section className="flex flex-col gap-2">
        <h3 className="font-mono text-lg font-bold text-foreground">
          The Phantom Code
        </h3>
        <p className="text-sm text-muted leading-relaxed">
          A 4-digit code (digits 0-9) emerges from a cryptographic seed. There
          is no fixed secret -- each round, the game derives a fresh random
          candidate from the seed, then enforces all accumulated constraints
          from your prior feedback. The code can change between rounds in
          unlocked positions, but it{" "}
          <strong className="text-foreground">never contradicts</strong>{" "}
          anything you've already learned.
        </p>
      </section>

      <section className="flex flex-col gap-3">
        <h3 className="font-mono text-lg font-bold text-foreground">
          Feedback Symbols
        </h3>
        <div className="flex flex-col gap-3">
          <div className="flex gap-3 items-start">
            <span className="text-[22px] text-seal leading-none shrink-0 mt-0.5">
              &#9679;
            </span>
            <div>
              <strong className="text-sm text-foreground block mb-0.5">
                Seal (Green)
              </strong>
              <p className="text-xs text-muted">
                Right digit, right position. This position is{" "}
                <strong className="text-foreground">locked forever</strong>.
              </p>
            </div>
          </div>
          <div className="flex gap-3 items-start">
            <span className="text-[22px] text-echo leading-none shrink-0 mt-0.5">
              &#9679;
            </span>
            <div>
              <strong className="text-sm text-foreground block mb-0.5">
                Echo (Yellow)
              </strong>
              <p className="text-xs text-muted">
                Right digit, wrong position. The digit is confirmed present and
                must remain in the code.
              </p>
            </div>
          </div>
          <div className="flex gap-3 items-start">
            <span className="text-[22px] text-miss-text leading-none shrink-0 mt-0.5">
              &#9679;
            </span>
            <div>
              <strong className="text-sm text-foreground block mb-0.5">
                Miss (Dark)
              </strong>
              <p className="text-xs text-muted">
                Not at this position. If a digit has only ever been Miss
                (never Echo or Seal), it is globally absent from the code.
              </p>
            </div>
          </div>
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="font-mono text-lg font-bold text-foreground">
          Position Locking
        </h3>
        <p className="text-sm text-muted leading-relaxed">
          Once you get a Seal on a position, that digit+position is frozen
          forever. The phantom code can never change there again. By later
          rounds, most or all positions are locked and the code is effectively
          static. Your goal: lock all 4 positions before your guesses run out.
        </p>
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="font-mono text-lg font-bold text-foreground">Tiers</h3>
        <p className="text-sm text-muted leading-relaxed">
          Choose a tier before each game. Higher tiers give you{" "}
          <strong className="text-foreground">fewer guesses</strong>, wager more
          PHANTOM, but offer bigger multipliers. With fewer guesses, the code
          has less time to crystallize -- that's the real challenge.
        </p>
        <div className="flex flex-col gap-px bg-border rounded-[6px] overflow-hidden mt-2">
          <div className="grid grid-cols-4 gap-0 bg-surface-2 px-3 py-2">
            <span className="font-mono text-xs font-semibold text-faint uppercase tracking-[0.06em]">
              Tier
            </span>
            <span className="font-mono text-xs font-semibold text-faint uppercase tracking-[0.06em]">
              Guesses
            </span>
            <span className="font-mono text-xs font-semibold text-faint uppercase tracking-[0.06em]">
              Wager
            </span>
            <span className="font-mono text-xs font-semibold text-faint uppercase tracking-[0.06em]">
              Payout
            </span>
          </div>
          {[
            ["Novice", "10", "10", "2x"],
            ["Standard", "7", "50", "5x"],
            ["Expert", "5", "200", "10x"],
          ].map(([tier, guesses, wager, payout]) => (
            <div
              key={tier}
              className="grid grid-cols-4 gap-0 bg-background px-3 py-2"
            >
              <span className="font-mono text-xs text-muted">{tier}</span>
              <span className="font-mono text-xs text-muted">{guesses}</span>
              <span className="font-mono text-xs text-muted">{wager}</span>
              <span className="font-mono text-xs text-muted">{payout}</span>
            </div>
          ))}
        </div>
        <p className="text-sm text-muted leading-relaxed mt-2">
          <strong className="text-foreground">Formula:</strong> payout = wager
          x multiplier x (1 + 0.1 x unused guesses)
        </p>
        <p className="text-sm text-muted leading-relaxed">
          Each unused guess adds +10% of the base payout as a speed bonus.
        </p>
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="font-mono text-lg font-bold text-foreground">
          Strategy
        </h3>
        <p className="text-sm text-muted leading-relaxed">
          <strong className="text-foreground">Pinning:</strong> Make diverse
          guesses early to generate maximum constraints -- the more constraints,
          the faster the code crystallizes.
        </p>
        <p className="text-sm text-muted leading-relaxed">
          <strong className="text-foreground">Tracking:</strong> Watch how
          feedback shifts between rounds to narrow down which positions are
          still in flux.
        </p>
        <p className="text-sm text-muted leading-relaxed">
          <strong className="text-foreground">Speed:</strong> Fewer rounds to
          crack = higher payout multiplier.
        </p>
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="font-mono text-lg font-bold text-foreground">
          ZK Architecture
        </h3>
        <p className="text-sm text-muted leading-relaxed">
          In the full version, every round's feedback is backed by a Noir
          zero-knowledge proof. The seed never touches the blockchain -- proving
          honest computation over private data on Stellar/Soroban. Two on-chain
          transactions total: one to start, one to settle with a single
          recursive proof.
        </p>
      </section>
    </div>
  );
}
