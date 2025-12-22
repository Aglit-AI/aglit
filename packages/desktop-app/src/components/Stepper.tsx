/**
 * Reusable Stepper Component
 *
 * A flexible stepper/progress indicator component that can be used for multi-step workflows.
 * Supports linear and non-linear flows, custom icons, and various visual states.
 */
import React, { memo } from 'react';

import { Check, LucideIcon } from 'lucide-react';

export interface Step {
  /** Unique identifier for the step */
  key: string;
  /** Display label for the step */
  label: string;
  /** Optional description shown below the label */
  description?: string;
  /** Optional custom icon for the step (overrides default numbering) */
  icon?: LucideIcon;
  /** Whether this step can be clicked to navigate (non-linear flow) */
  clickable?: boolean;
}

type StepStatus = 'completed' | 'current' | 'upcoming' | 'error';

interface StepperProps {
  /** Array of step configurations */
  steps: Step[];
  /** Key of the currently active step */
  currentStepKey: string;
  /** Optional callback when a clickable step is clicked */
  onStepClick?: (stepKey: string) => void;
  /** Optional custom status for each step (overrides automatic calculation) */
  stepStatuses?: Record<string, StepStatus>;
  /** Layout orientation */
  orientation?: 'horizontal' | 'vertical';
  /** Size variant */
  size?: 'sm' | 'md' | 'lg';
  /** Whether to show step descriptions */
  showDescriptions?: boolean;
  /** Custom className for the container */
  className?: string;
}

export const Stepper = memo(function Stepper({
  steps,
  currentStepKey,
  onStepClick,
  stepStatuses,
  orientation = 'horizontal',
  size = 'md',
  showDescriptions = false,
  className = '',
}: StepperProps) {
  const currentIndex = steps.findIndex(s => s.key === currentStepKey);

  const getStepStatus = (step: Step, index: number): StepStatus => {
    // Use custom status if provided
    if (stepStatuses && stepStatuses[step.key]) {
      return stepStatuses[step.key];
    }

    // Otherwise calculate based on position
    if (index < currentIndex) return 'completed';
    if (index === currentIndex) return 'current';
    return 'upcoming';
  };

  const getSizeClasses = () => {
    switch (size) {
      case 'sm':
        return {
          circle: 'h-6 w-6',
          iconClass: 'h-3 w-3',
          iconSize: 12,
          label: 'text-[10px]',
          description: 'text-[9px]',
          connector: orientation === 'horizontal' ? 'w-8 h-0.5' : 'h-8 w-0.5',
        };
      case 'lg':
        return {
          circle: 'h-11 w-11',
          iconClass: 'h-6 w-6',
          iconSize: 22,
          label: 'text-sm',
          description: 'text-xs',
          connector: orientation === 'horizontal' ? 'w-16 h-0.5' : 'h-16 w-0.5',
        };
      default: // md
        return {
          circle: 'h-9 w-9',
          iconClass: 'h-5 w-5',
          iconSize: 18,
          label: 'text-xs',
          description: 'text-[10px]',
          connector: orientation === 'horizontal' ? 'w-12 h-0.5' : 'h-12 w-0.5',
        };
    }
  };

  const sizeClasses = getSizeClasses();

  const getStepStyles = (status: StepStatus) => {
    switch (status) {
      case 'completed':
        return {
          circle: 'border-blue-400 bg-blue-500 text-white',
          label: 'text-blue-300',
          connector: 'bg-blue-400',
        };
      case 'current':
        return {
          circle: 'border-blue-400 bg-blue-500 text-white shadow-[0_0_10px_rgba(59,130,246,0.5)]',
          label: 'text-blue-300 font-medium',
          connector: 'bg-slate-700',
        };
      case 'error':
        return {
          circle: 'border-red-400 bg-red-500 text-white',
          label: 'text-red-300',
          connector: 'bg-slate-700',
        };
      default: // upcoming
        return {
          circle: 'border-slate-600 bg-slate-800 text-slate-400',
          label: 'text-slate-500',
          connector: 'bg-slate-700',
        };
    }
  };

  const renderStepCircle = (step: Step, index: number, status: StepStatus) => {
    const styles = getStepStyles(status);
    const Icon = step.icon;

    return (
      <div
        className={`flex ${sizeClasses.circle} items-center justify-center rounded-full border-2 transition-all ${styles.circle}`}
      >
        <span className={`flex items-center justify-center ${sizeClasses.iconClass}`}>
          {status === 'completed' && !Icon ? (
            <Check size={sizeClasses.iconSize} />
          ) : Icon ? (
            <Icon size={sizeClasses.iconSize} />
          ) : (
            <span className={`${sizeClasses.label} leading-none`}>{index + 1}</span>
          )}
        </span>
      </div>
    );
  };

  const renderStepContent = (step: Step, status: StepStatus) => {
    const styles = getStepStyles(status);

    return (
      <div className={orientation === 'horizontal' ? 'text-center mt-2' : 'ml-4'}>
        <div className={`${sizeClasses.label} ${styles.label} transition-colors`}>{step.label}</div>
        {showDescriptions && step.description && (
          <div className={`${sizeClasses.description} text-slate-500`}>{step.description}</div>
        )}
      </div>
    );
  };

  const renderConnector = (index: number) => {
    if (index >= steps.length - 1) return null;

    const currentStatus = getStepStatus(steps[index], index);
    const styles = getStepStyles(currentStatus);

    return (
      <div
        className={`${sizeClasses.connector} ${styles.connector} ${
          orientation === 'horizontal' ? 'mx-2' : 'my-2 ml-4'
        } transition-colors`}
      />
    );
  };

  if (orientation === 'vertical') {
    return (
      <div className={`flex flex-col ${className}`}>
        {steps.map((step, index) => {
          const status = getStepStatus(step, index);
          const isClickable = step.clickable && onStepClick && status !== 'current';

          return (
            <React.Fragment key={step.key}>
              <div className="flex items-start">
                <button
                  type="button"
                  onClick={() => isClickable && onStepClick(step.key)}
                  disabled={!isClickable}
                  className={`flex items-start ${
                    isClickable ? 'cursor-pointer hover:opacity-80' : 'cursor-default'
                  } transition-opacity disabled:cursor-default`}
                >
                  {renderStepCircle(step, index, status)}
                  {renderStepContent(step, status)}
                </button>
              </div>
              {renderConnector(index)}
            </React.Fragment>
          );
        })}
      </div>
    );
  }

  // Horizontal orientation
  return (
    <div className={`flex items-center justify-center ${className}`}>
      {steps.map((step, index) => {
        const status = getStepStatus(step, index);
        const isClickable = step.clickable && onStepClick && status !== 'current';

        return (
          <React.Fragment key={step.key}>
            <div className="flex flex-col items-center">
              <button
                type="button"
                onClick={() => isClickable && onStepClick(step.key)}
                disabled={!isClickable}
                className={`flex flex-col items-center ${
                  isClickable ? 'cursor-pointer hover:opacity-80' : 'cursor-default'
                } transition-opacity disabled:cursor-default`}
              >
                {renderStepCircle(step, index, status)}
                {renderStepContent(step, status)}
              </button>
            </div>
            {renderConnector(index)}
          </React.Fragment>
        );
      })}
    </div>
  );
});
