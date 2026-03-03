import { useTypedTranslation } from '@/i18n';

import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';

interface VersionChangePoint {
  x: number;
  date: string;
  dateLabel: string;
  version: string;
}

interface EvaluationTrendCardProps {
  agentName: string;
  chartData: Record<string, any>[];
  uniqueProviderModels: string[];
  providerModelColors: Record<string, string>;
  versionChangePoints: VersionChangePoint[];
  timeRange: '7d' | '30d' | '90d' | 'all';
  onTimeRangeChange: (range: '7d' | '30d' | '90d' | 'all') => void;
}

export function EvaluationTrendCard({
  agentName,
  chartData,
  uniqueProviderModels,
  providerModelColors,
  versionChangePoints,
  timeRange,
  onTimeRangeChange,
}: EvaluationTrendCardProps) {
  const { t } = useTypedTranslation();
  const timeRangeLabels: Record<string, string> = {
    '7d': t('agents.evaluation.trend.timeRanges.7d'),
    '30d': t('agents.evaluation.trend.timeRanges.30d'),
    '90d': t('agents.evaluation.trend.timeRanges.90d'),
    all: t('agents.evaluation.trend.timeRanges.all'),
  };

  return (
    <DetailSectionCard
      title={t('agents.evaluation.trend.title')}
      description={t('agents.evaluation.trend.description', { agentName })}
      headerRight={
        <div className="flex items-center gap-1 rounded-lg border border-neutral-200 dark:border-neutral-700 p-0.5">
          {(['7d', '30d', '90d', 'all'] as const).map(range => (
            <button
              key={range}
              type="button"
              onClick={() => onTimeRangeChange(range)}
              className={`px-2 py-1 text-xs rounded-md transition-colors ${
                timeRange === range
                  ? 'bg-neutral-200 dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 font-medium'
                  : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100'
              }`}
            >
              {timeRangeLabels[range]}
            </button>
          ))}
        </div>
      }
    >
      <div className="relative h-40">
        {chartData.length > 0 ? (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart
              data={chartData}
              margin={{
                top: 10,
                right: 10,
                left: 15,
                bottom: 5,
              }}
            >
              <CartesianGrid
                strokeDasharray="3 3"
                stroke="currentColor"
                className="text-neutral-200 dark:text-neutral-700"
                opacity={0.3}
              />
              <XAxis
                dataKey="name"
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 10, fill: 'currentColor' }}
                className="text-neutral-400 dark:text-neutral-500"
                interval="preserveStartEnd"
              />
              <YAxis
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 10, fill: 'currentColor' }}
                className="text-neutral-500 dark:text-neutral-400"
                domain={[0, 100]}
                type="number"
                ticks={[0, 25, 50, 75, 100]}
                interval={0}
                allowDecimals={false}
                tickFormatter={(value: number) => `${value}%`}
                width={30}
              />
              <Tooltip
                content={({
                  active,
                  payload,
                }: {
                  active?: boolean;
                  payload?: ReadonlyArray<{ payload: Record<string, any> }>;
                }) => {
                  if (active && payload && payload.length) {
                    const data = payload[0].payload as Record<string, any>;
                    const activeProviderModel = uniqueProviderModels.find(
                      pm => data[`score_${pm.replace(/[./]/g, '_')}`] !== undefined
                    );

                    if (!activeProviderModel) return null;

                    const score = data[`score_${activeProviderModel.replace(/[./]/g, '_')}`];
                    const actualScore =
                      data[`actualScore_${activeProviderModel.replace(/[./]/g, '_')}`];
                    const providers = data.providers as string[] | undefined;
                    const models = data.models as string[] | undefined;

                    return (
                      <div className="bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 rounded-lg p-3 shadow-lg max-w-xs">
                        <p className="text-xs font-medium text-neutral-900 dark:text-neutral-100">
                          {t('agents.evaluation.trend.tooltip.dayNumber', {
                            number: data.reportNumber,
                          })}
                        </p>
                        <p className="text-xs text-neutral-600 dark:text-neutral-400">
                          {data.fullDate}
                        </p>
                        {data.agentVersion && (
                          <p className="text-xs text-neutral-600 dark:text-neutral-400">
                            {t('agents.evaluation.trend.tooltip.version', {
                              version: data.agentVersion,
                            })}
                          </p>
                        )}
                        {providers && providers.length > 0 && (
                          <p className="text-xs text-neutral-600 dark:text-neutral-400">
                            {t(
                              providers.length > 1
                                ? 'agents.evaluation.trend.tooltip.providers'
                                : 'agents.evaluation.trend.tooltip.provider',
                              {
                                list: providers.join(', '),
                              }
                            )}
                          </p>
                        )}
                        {models && models.length > 0 && (
                          <p className="text-xs text-neutral-600 dark:text-neutral-400 truncate">
                            {t(
                              models.length > 1
                                ? 'agents.evaluation.trend.tooltip.models'
                                : 'agents.evaluation.trend.tooltip.model',
                              {
                                list: models.join(', '),
                              }
                            )}
                          </p>
                        )}
                        <p className="text-xs text-emerald-600 dark:text-emerald-400 font-medium mt-1">
                          {t('agents.evaluation.trend.tooltip.scoreWithDailyAverage', {
                            score,
                            average: actualScore,
                          })}
                        </p>
                        <p className="text-xs text-neutral-600 dark:text-neutral-400 mt-1">
                          {data.evaluationsCount
                            ? t('agents.evaluation.trend.tooltip.evaluationsCount', {
                                count: Number(data.evaluationsCount),
                              })
                            : data.summary}
                        </p>
                        {data.isVersionChange && (
                          <p className="text-xs text-amber-600 dark:text-amber-400 mt-1 font-medium">
                            {t('agents.evaluation.trend.tooltip.versionChanged', {
                              version: data.agentVersion,
                            })}
                          </p>
                        )}
                      </div>
                    );
                  }
                  return null;
                }}
              />
              {/* Version change vertical markers */}
              {versionChangePoints.map((point, idx) => (
                <ReferenceLine
                  key={`version-change-${idx}`}
                  x={point.dateLabel}
                  stroke="rgb(251, 191, 36)"
                  strokeDasharray="4 4"
                  strokeWidth={1.5}
                  label={{
                    value: `v${point.version}`,
                    position: 'top',
                    fill: 'rgb(251, 191, 36)',
                    fontSize: 9,
                    fontWeight: 500,
                  }}
                />
              ))}
              {uniqueProviderModels.map(pm => {
                const dataKey = `score_${pm.replace(/[./]/g, '_')}`;
                const color = providerModelColors[pm] || '#22c55e';

                return (
                  <Line
                    key={pm}
                    type="monotone"
                    dataKey={dataKey}
                    stroke={color}
                    strokeWidth={2}
                    dot={{ fill: color, strokeWidth: 2, r: 4 }}
                    activeDot={{ r: 6, stroke: color, strokeWidth: 2 }}
                    connectNulls
                    name={pm}
                  />
                );
              })}
            </LineChart>
          </ResponsiveContainer>
        ) : (
          <div className="flex items-center justify-center h-full text-neutral-500 dark:text-neutral-400">
            <p className="text-sm">{t('agents.evaluation.trend.noData')}</p>
          </div>
        )}
      </div>

      {Object.keys(providerModelColors).length > 0 && (
        <div className="mt-4 flex flex-wrap gap-3 text-xs">
          <span className="text-neutral-600 dark:text-neutral-400 font-medium">
            {t('agents.evaluation.trend.providerModelLabel')}
          </span>
          {Object.entries(providerModelColors).map(([pm, color]) => (
            <div key={pm} className="flex items-center gap-1">
              <div
                className="w-3 h-3 rounded-full border border-white dark:border-neutral-700"
                style={{ backgroundColor: color }}
              />
              <span className="text-neutral-700 dark:text-neutral-300">{pm}</span>
            </div>
          ))}
          {versionChangePoints.length > 0 && (
            <>
              <span className="text-neutral-400 dark:text-neutral-500">|</span>
              <div className="flex items-center gap-1">
                <div className="w-3 h-0.5 border-t-2 border-dashed border-amber-400" />
                <span className="text-neutral-700 dark:text-neutral-300">
                  {t('agents.evaluation.trend.versionChangeLabel')}
                </span>
              </div>
            </>
          )}
        </div>
      )}
    </DetailSectionCard>
  );
}
