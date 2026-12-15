import { type RoundRecord, roundWins, scoreTotals } from '../engine/index.ts';
import { useI18n } from './i18n.ts';

/** Running scoreboard across the rounds played by the same seats. */
export function Scoreboard({ names, history, mySeat }: { names: string[]; history: RoundRecord[]; mySeat: number }) {
  const { t } = useI18n();
  if (history.length === 0) return null;
  const totals = scoreTotals(history, names.length);
  const wins = roundWins(history, names.length);
  const lead = Math.max(...totals);
  return (
    <div className="scoreboard" data-testid="scoreboard">
      <h3>{t('score.title', { count: history.length })}</h3>
      <div className="score-scroll">
        <table>
          <thead>
            <tr>
              <th>{t('score.player')}</th>
              {history.map((h) => (
                <th key={h.round}>{t('score.round', { round: h.round })}</th>
              ))}
              <th>{t('score.wins')}</th>
              <th>{t('score.total')}</th>
            </tr>
          </thead>
          <tbody>
            {names.map((name, seat) => (
              <tr key={seat} className={`${seat === mySeat ? 'you' : ''} ${totals[seat] === lead ? 'lead' : ''}`} data-testid="score-row">
                <th scope="row">
                  <bdi>{name}</bdi>
                </th>
                {history.map((h) => (
                  <td key={h.round} className={h.winner === seat ? 'won' : h.deltas[seat] < 0 ? 'neg' : ''}>
                    {h.deltas[seat] > 0 ? '+' : ''}
                    {h.deltas[seat]}
                  </td>
                ))}
                <td>{wins[seat]}</td>
                <td className="total" data-testid="score-total">
                  {totals[seat]}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
