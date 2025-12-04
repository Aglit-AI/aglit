import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';

interface EvaluationTrendCardProps {
  agentName: string;
  chartData: Record<string, any>[];
  uniqueVersions: string[];
  versionColors: Record<string, string>;
}

export function EvaluationTrendCard({
  agentName,
  chartData,
  uniqueVersions,
  versionColors,
}: EvaluationTrendCardProps) {
  return (
    <DetailSectionCard
      title="Weighted Average Score"
      description={`A weighted score between 1-100 for ${agentName} based on recent evaluations.`}
    >
      <div className="relative h-32">
        {chartData.length > 0 ? (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart
              data={chartData}
              margin={{
                top: 5,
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
                  payload?: ReadonlyArray<{ payload: Record<string, string | number> }>;
                }) => {
                  if (active && payload && payload.length) {
                    const data = payload[0].payload as Record<string, string | number>;
                    const activeVersion = uniqueVersions.find(
                      version => data[`score_${version.replace(/\./g, '_')}`] !== undefined
                    );

                    if (!activeVersion) return null;

                    const score = data[`score_${activeVersion.replace(/\./g, '_')}`];
                    const actualScore = data[`actualScore_${activeVersion.replace(/\./g, '_')}`];

                    return (
                      <div className="bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 rounded-lg p-3 shadow-lg">
                        <p className="text-xs font-medium text-neutral-900 dark:text-neutral-100">
                          Day #{data.reportNumber}
                        </p>
                        <p className="text-xs text-neutral-600 dark:text-neutral-400">
                          {data.fullDate}
                        </p>
                        <p className="text-xs text-neutral-600 dark:text-neutral-400">
                          Version: {activeVersion}
                        </p>
                        <p className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">
                          Score: {score}% (Daily Avg: {actualScore}%)
                        </p>
                        <p className="text-xs text-neutral-600 dark:text-neutral-400 mt-1">
                          {data.evaluationsCount
                            ? `${data.evaluationsCount} evaluation${Number(data.evaluationsCount) > 1 ? 's' : ''}`
                            : data.summary}
                        </p>
                      </div>
                    );
                  }
                  return null;
                }}
              />
              {uniqueVersions.map(version => {
                const dataKey = `score_${version.replace(/\./g, '_')}`;
                const color = versionColors[version] || '#22c55e';

                return (
                  <Line
                    key={version}
                    type="monotone"
                    dataKey={dataKey}
                    stroke={color}
                    strokeWidth={2}
                    dot={{ fill: color, strokeWidth: 2, r: 4 }}
                    activeDot={{ r: 6, stroke: color, strokeWidth: 2 }}
                    connectNulls
                    name={version}
                  />
                );
              })}
            </LineChart>
          </ResponsiveContainer>
        ) : (
          <div className="flex items-center justify-center h-full text-neutral-500 dark:text-neutral-400">
            <p className="text-sm">No evaluation data available for trend analysis</p>
          </div>
        )}
      </div>

      {Object.keys(versionColors).length > 0 && (
        <div className="mt-4 flex flex-wrap gap-3 text-xs">
          <span className="text-neutral-600 dark:text-neutral-400 font-medium">
            {Object.keys(versionColors).length > 1 ? 'Versions:' : 'Version:'}
          </span>
          {Object.entries(versionColors).map(([version, color]) => (
            <div key={version} className="flex items-center gap-1">
              <div
                className="w-3 h-3 rounded-full border border-white"
                style={{ backgroundColor: color }}
              />
              <span className="text-neutral-700 dark:text-neutral-300">{version}</span>
            </div>
          ))}
        </div>
      )}
    </DetailSectionCard>
  );
}
