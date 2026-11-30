import { useState } from 'react';

interface StageDetailsProps {
  stages: {
    analyze?: {
      fitScore: number;
      missingKeywords: Array<{ keyword: string; reason: string }>;
      analysis: string;
    };
    rewrite?: {
      summary: string;
      experience: Array<{
        bullets: string[];
        suggested_bullets: string[];
        description: string;
      }>;
      skills: Record<string, string[]>;
    };
    ats?: {
      formatScore: number;
      keywordScore: number;
      semanticScore: number;
      overallScore: number;
      flags: Array<{
        type: string;
        severity: string;
        message: string;
        location: string;
      }>;
      recommendations: string[];
    };
    corrections?: Array<{
      pass: number;
      atsResult: {
        formatScore: number;
        keywordScore: number;
        semanticScore: number;
        overallScore: number;
        flags: Array<{
          type: string;
          severity: string;
          message: string;
          location: string;
        }>;
        recommendations: string[];
      };
      changesMade: string[];
    }>;
  };
}

const SEVERITY_COLORS: Record<string, string> = {
  critical: 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400',
  warning: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-400',
  info: 'bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-400',
};

const TYPE_LABELS: Record<string, string> = {
  missing_keyword: 'Missing Keyword',
  formatting: 'Formatting',
  date_format: 'Date Format',
  vague_bullet: 'Vague Bullet',
  alignment: 'Alignment',
};

export function StageDetails({ stages }: StageDetailsProps) {
  const [expandedStage, setExpandedStage] = useState<string | null>('analyze');

  const renderStage = (title: string, content: React.ReactNode, stageKey: string, hasContent: boolean) => (
    <div key={stageKey} className="border border-gray-200 dark:border-gray-700 rounded-lg overflow-hidden">
      <button
        type="button"
        onClick={() => setExpandedStage(expandedStage === stageKey ? null : stageKey)}
        className="w-full px-4 py-3 bg-gray-50 dark:bg-gray-800 flex items-center justify-between hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
      >
        <div className="flex items-center gap-3">
          <svg
            className={`w-5 h-5 text-gray-500 dark:text-gray-400 transition-transform ${expandedStage === stageKey ? 'rotate-90' : ''}`}
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
          </svg>
          <span className="font-medium text-gray-900 dark:text-white">{title}</span>
          {hasContent ? (
            <span className="px-2 py-0.5 text-xs font-medium bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200 rounded-full">
              Complete
            </span>
          ) : (
            <span className="px-2 py-0.5 text-xs font-medium bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300 rounded-full">
              Skipped
            </span>
          )}
        </div>
      </button>

      {expandedStage === stageKey && (
        <div className="p-4 space-y-4 border-t border-gray-200 dark:border-gray-700">
          {content}
        </div>
      )}
    </div>
  );

  const renderScore = (label: string, score: number, color: string) => (
    <div className="text-center p-4 rounded-lg bg-gray-50 dark:bg-gray-800">
      <div className="text-3xl font-bold" style={{ color }}>
        {score}
      </div>
      <div className="text-sm text-gray-500 dark:text-gray-400">{label}</div>
    </div>
  );

  const renderFlag = (flag: { type: string; severity: string; message: string; location: string }) => (
    <div className={`p-3 rounded border ${SEVERITY_COLORS[flag.severity] || 'bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-300'}`}>
      <div className="flex items-start gap-2">
        <span className="font-medium capitalize">{TYPE_LABELS[flag.type] || flag.type}</span>
        <span className="text-xs font-medium px-1.5 py-0.5 rounded bg-white/50 dark:bg-black/20">
          {flag.severity.toUpperCase()}
        </span>
      </div>
      <div className="mt-1 text-sm">{flag.message}</div>
      <div className="mt-1 text-xs text-gray-500 dark:text-gray-400 font-mono">Location: {flag.location}</div>
    </div>
  );

  return (
    <div className="space-y-4">
      {/* Stage 1: Analyze */}
      {renderStage(
        'Stage 1: Analyze — Fit Score & Missing Keywords',
        stages.analyze ? (
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {renderScore('Fit Score', stages.analyze.fitScore, stages.analyze.fitScore >= 7 ? '#22c55e' : stages.analyze.fitScore >= 4 ? '#f59e0b' : '#ef4444')}
            </div>
            <div>
              <h4 className="font-medium text-gray-900 dark:text-white mb-2">Analysis</h4>
              <p className="text-sm text-gray-600 dark:text-gray-400 whitespace-pre-wrap">{stages.analyze.analysis}</p>
            </div>
            {stages.analyze.missingKeywords.length > 0 && (
              <div>
                <h4 className="font-medium text-gray-900 dark:text-white mb-2">Missing Keywords</h4>
                <div className="space-y-2">
                  {stages.analyze.missingKeywords.map((kw, i) => (
                    <div key={i} className="p-3 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded">
                      <div className="font-medium text-blue-800 dark:text-blue-200">{kw.keyword}</div>
                      <div className="text-sm text-blue-700 dark:text-blue-300">{kw.reason}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          <p className="text-gray-500 dark:text-gray-400">Stage not run (single-stage mode)</p>
        ),
        'analyze',
        !!stages.analyze
      )}

      {/* Stage 2: Rewrite */}
      {renderStage(
        'Stage 2: Rewrite — XYZ Formula Application',
        stages.rewrite ? (
          <div className="space-y-4">
            <div>
              <h4 className="font-medium text-gray-900 dark:text-white mb-2">Tailored Summary</h4>
              <p className="text-sm text-gray-600 dark:text-gray-400 whitespace-pre-wrap">{stages.rewrite.summary}</p>
            </div>
            {Object.keys(stages.rewrite.skills).length > 0 && (
              <div>
                <h4 className="font-medium text-gray-900 dark:text-white mb-2">Skills Categories</h4>
                <div className="flex flex-wrap gap-2">
                  {Object.entries(stages.rewrite.skills).map(([category, skills]) => (
                    <div key={category} className="px-3 py-1 bg-gray-100 dark:bg-gray-700 rounded text-sm">
                      <span className="font-medium">{category}:</span>{' '}
                      {skills.join(', ')}
                    </div>
                  ))}
                </div>
              </div>
            )}
            {stages.rewrite.experience.length > 0 && (
              <div>
                <h4 className="font-medium text-gray-900 dark:text-white mb-2">Experience Rewrites</h4>
                <div className="space-y-3">
                  {stages.rewrite.experience.map((exp, i) => (
                    <div key={i} className="p-3 bg-gray-50 dark:bg-gray-800 rounded border border-gray-200 dark:border-gray-700">
                      <div className="font-medium text-gray-900 dark:text-white mb-2">Role {i + 1}</div>
                      {exp.bullets.length > 0 && (
                        <div>
                          <h5 className="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">Primary Bullets (XYZ)</h5>
                          <ul className="space-y-1 ml-4 list-disc">
                            {exp.bullets.map((bullet, j) => (
                              <li key={j} className="text-sm text-gray-700 dark:text-gray-300">{bullet}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {exp.suggested_bullets.length > 0 && (
                        <div className="mt-2">
                          <h5 className="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1">Suggested Alternative Bullets</h5>
                          <ul className="space-y-1 ml-4 list-disc">
                            {exp.suggested_bullets.map((bullet, j) => (
                              <li key={j} className="text-sm text-purple-700 dark:text-purple-300">{bullet}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          <p className="text-gray-500 dark:text-gray-400">Stage not run</p>
        ),
        'rewrite',
        !!stages.rewrite
      )}

      {/* Stage 3: ATS Scan */}
      {renderStage(
        'Stage 3: ATS Scan — Three-Score Audit',
        stages.ats ? (
          <div className="space-y-4">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              {renderScore('Format', stages.ats.formatScore, '#22c55e')}
              {renderScore('Keyword', stages.ats.keywordScore, '#3b82f6')}
              {renderScore('Semantic', stages.ats.semanticScore, '#8b5cf6')}
              {renderScore('Overall', stages.ats.overallScore, '#ef4444')}
            </div>
            {stages.ats.flags.length > 0 && (
              <div>
                <h4 className="font-medium text-gray-900 dark:text-white mb-2">
                  Flags ({stages.ats.flags.filter(f => f.severity === 'critical').length} critical, {stages.ats.flags.filter(f => f.severity === 'warning').length} warning)
                </h4>
                <div className="space-y-2 max-h-64 overflow-y-auto">
                  {stages.ats.flags.map((flag, i) => renderFlag(flag))}
                </div>
              </div>
            )}
            {stages.ats.recommendations.length > 0 && (
              <div>
                <h4 className="font-medium text-gray-900 dark:text-white mb-2">Recommendations</h4>
                <ul className="space-y-1 list-disc ml-4">
                  {stages.ats.recommendations.map((rec, i) => (
                    <li key={i} className="text-sm text-gray-700 dark:text-gray-300">{rec}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ) : (
          <p className="text-gray-500 dark:text-gray-400">Stage not run</p>
        ),
        'ats',
        !!stages.ats
      )}

      {/* Stage 4: ATS Corrections */}
      {stages.corrections && stages.corrections.length > 0 && (
        <div className="space-y-4">
          {stages.corrections.map((correction, idx) => (
            <div key={idx} className="border border-purple-200 dark:border-purple-800 rounded-lg overflow-hidden">
              <button
                type="button"
                onClick={() => setExpandedStage(expandedStage === `correction-${idx}` ? null : `correction-${idx}`)}
                className="w-full px-4 py-3 bg-purple-50 dark:bg-purple-900/20 flex items-center justify-between hover:bg-purple-100 dark:hover:bg-purple-900/30 transition-colors"
              >
                <div className="flex items-center gap-3">
                  <svg
                    className={`w-5 h-5 text-purple-500 transition-transform ${expandedStage === `correction-${idx}` ? 'rotate-90' : ''}`}
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                  </svg>
                  <span className="font-medium text-gray-900 dark:text-white">
                    Stage 4: ATS Correction Pass {correction.pass}
                  </span>
                  <span className="px-2 py-0.5 text-xs font-medium bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200 rounded-full">
                    Applied
                  </span>
                </div>
              </button>

              {expandedStage === `correction-${idx}` && (
                <div className="p-4 space-y-4 border-t border-purple-200 dark:border-purple-800">
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                    {renderScore('Format', correction.atsResult.formatScore, '#22c55e')}
                    {renderScore('Keyword', correction.atsResult.keywordScore, '#3b82f6')}
                    {renderScore('Semantic', correction.atsResult.semanticScore, '#8b5cf6')}
                    {renderScore('Overall', correction.atsResult.overallScore, '#ef4444')}
                  </div>
                  {correction.changesMade.length > 0 && (
                    <div>
                      <h4 className="font-medium text-gray-900 dark:text-white mb-2">Changes Made</h4>
                      <ul className="space-y-1 list-disc ml-4">
                        {correction.changesMade.map((change, i) => (
                          <li key={i} className="text-sm text-gray-700 dark:text-gray-300">{change}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {correction.atsResult.flags.length > 0 && (
                    <div>
                      <h4 className="font-medium text-gray-900 dark:text-white mb-2">Remaining Flags</h4>
                      <div className="space-y-2">
                        {correction.atsResult.flags.map((flag, i) => renderFlag(flag))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}