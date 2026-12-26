import { useId, useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Calendar, Clock, Hand, Power, Layers, Code, ListOrdered, Tag, ChevronDown, ChevronUp } from 'lucide-react';
import type { ScheduleOptionsProps, ScheduleType } from './types';
import {
  formatDateInput,
  formatTimeInput,
  parseDateInput,
  parseTimeInput,
  getDatePlaceholder,
  getTimePlaceholder,
  toDateTimeLocalValue,
  type DateFormat,
  type TimeFormat,
} from '../../utils/date';
import { NumberInput } from '../NumberInput';

/**
 * Schedule options component for queue items.
 * Includes schedule type (ASAP/Queue/Schedule), datetime picker,
 * and options for require previous success and auto power off.
 */
export function ScheduleOptionsPanel({
  options,
  onChange,
  dateFormat = 'system',
  timeFormat = 'system',
  canControlPrinter = true,
  showStagger = false,
  printerCount = 0,
  hasGcodeSnippets = false,
  needsReview = false,
  inWorkspace = false,
  pastDue = false,
  materialIssue = false,
}: ScheduleOptionsProps & { inWorkspace?: boolean; materialIssue?: boolean; pastDue?: boolean }) {
  const { t } = useTranslation();
  const optionsId = useId();
  const [expanded, setOptionsOpen] = useState(() =>
    !!(options.label || options.requirePreviousSuccess || options.autoOffAfter)
  );
  const [dateValue, setDateValue] = useState('');
  const [timeValue, setTimeValue] = useState('');
  const [isDateValid, setIsDateValid] = useState(true);
  const [isTimeValid, setIsTimeValid] = useState(true);
  const hiddenInputRef = useRef<HTMLInputElement>(null);
  const isInitializedRef = useRef(false);

  // Initialize or sync from options.scheduledTime
  useEffect(() => {
    if (options.scheduleType !== 'scheduled') {
      isInitializedRef.current = false;
      return;
    }

    // Initialize once per visit. While typing, a temporarily empty value must
    // stay empty rather than being replaced with another default.
    if (!isInitializedRef.current) {
      isInitializedRef.current = true;
      let date = new Date(options.scheduledTime);
      if (!Number.isFinite(date.getTime())) {
        date = new Date();
        date.setHours(date.getHours() + 1, 0, 0, 0);
        onChange({ ...options, scheduledTime: toDateTimeLocalValue(date) });
      }

      setDateValue(formatDateInput(date, dateFormat as DateFormat));
      setTimeValue(formatTimeInput(date, timeFormat as TimeFormat));
      setIsDateValid(true);
      setIsTimeValid(true);
    }
  }, [options.scheduleType, options.scheduledTime, dateFormat, timeFormat, onChange, options]);

  const handleScheduleTypeChange = (scheduleType: ScheduleType) => {
    onChange({
      ...options,
      scheduleType,
      // A scheduled job can wait for a manual start too (#3819); only "print now" can't.
      requireManualStart: scheduleType === 'asap' ? false : options.requireManualStart,
    });
  };

  const updateScheduledTime = (newDateValue: string, newTimeValue: string) => {
    const parsedDate = parseDateInput(newDateValue, dateFormat as DateFormat);
    const parsedTime = parseTimeInput(newTimeValue);
    if (parsedDate && parsedTime) {
      parsedDate.setHours(parsedTime.hours, parsedTime.minutes, 0, 0);
    }
    // A skipped hour at the daylight-saving transition is not the time entered.
    const validTime = !!parsedTime && (!parsedDate || (parsedDate.getHours() === parsedTime.hours &&
      parsedDate.getMinutes() === parsedTime.minutes));
    setIsDateValid(!!parsedDate);
    setIsTimeValid(validTime);
    onChange({ ...options, scheduledTime: parsedDate && validTime ? toDateTimeLocalValue(parsedDate) : '' });
  };

  const handleDateChange = (value: string) => {
    setDateValue(value);
    updateScheduledTime(value, timeValue);
  };

  const handleTimeChange = (value: string) => {
    setTimeValue(value);
    updateScheduledTime(dateValue, value);
  };

  const chooseTime = (value: string) => {
    const date = new Date(value);
    const valid = Number.isFinite(date.getTime()) && toDateTimeLocalValue(date) === value;
    setDateValue(valid ? formatDateInput(date, dateFormat) : '');
    setTimeValue(valid ? formatTimeInput(date, timeFormat) : '');
    setIsDateValid(valid);
    setIsTimeValid(valid);
    onChange({ ...options, scheduledTime: valid ? value : '' });
  };

  const openCalendar = () => {
    const picker = hiddenInputRef.current;
    if (!picker) return;
    if (picker.showPicker) picker.showPicker();
    else picker.click();
  };
  const errorId = !isDateValid || !isTimeValid || pastDue ? optionsId + '-schedule-error' : undefined;

  // Keep enabled conditions visible even when the optional controls are folded away.
  // Manual start, review, injected G-code and staggering always remain outside.
  const activeOptions = [
    options.label,
    options.requirePreviousSuccess && t('queue.bulkEdit.requirePrevious'),
    options.autoOffAfter && t('queue.bulkEdit.autoPowerOff'),
  ].filter(Boolean);
  const labelField = (
    <div>
      <label htmlFor="queueLabel" className="flex items-center gap-1 text-sm text-bambu-gray mb-1">
        <Tag className="w-3.5 h-3.5" />
        {t('printModal.label')}
      </label>
      <input
        id="queueLabel"
        type="text"
        maxLength={100}
        value={options.label ?? ''}
        onChange={(e) => onChange({ ...options, label: e.target.value })}
        placeholder={t('printModal.labelPlaceholder')}
        className="w-full px-3 py-2 bg-bambu-dark border border-bambu-dark-tertiary rounded-lg text-white text-sm focus:outline-none focus:ring-1 focus:ring-bambu-green"
      />
    </div>
  );
  const timingHelp = (
    <p className="ws-print-help text-xs text-bambu-gray">
      {options.scheduleType === 'asap'
        ? t('printModal.helpAsap')
        : options.scheduleType === 'scheduled'
        ? t('printModal.helpSchedule')
        : t('printModal.helpQueue')}
    </p>
  );

  return (
    <div className="ws-print-schedule space-y-4">
      {/* Schedule type */}
      <div>
        <label className="block text-sm text-bambu-gray mb-2">{t('printModal.whenToPrint')}</label>
        <div className="ws-print-timing flex gap-2" role={inWorkspace ? 'group' : undefined}
          aria-label={inWorkspace ? t('printModal.whenToPrint') : undefined}>
          <button
            type="button"
            className={`flex-1 px-2 py-2 rounded-lg border text-sm flex items-center justify-center gap-1.5 transition-colors ${
              options.scheduleType === 'asap'
                ? 'bg-bambu-green border-bambu-green text-white'
                : 'bg-bambu-dark border-bambu-dark-tertiary text-bambu-gray hover:text-white'
            }`}
            aria-pressed={options.scheduleType === 'asap'}
            onClick={() => handleScheduleTypeChange('asap')}
          >
            <Clock className="w-4 h-4" />
            {t('printModal.asap')}
          </button>
          <button
            type="button"
            className={`flex-1 px-2 py-2 rounded-lg border text-sm flex items-center justify-center gap-1.5 transition-colors ${
              options.scheduleType === 'queue'
                ? 'bg-bambu-green border-bambu-green text-white'
                : 'bg-bambu-dark border-bambu-dark-tertiary text-bambu-gray hover:text-white'
            }`}
            aria-pressed={options.scheduleType === 'queue'}
            onClick={() => handleScheduleTypeChange('queue')}
          >
            <ListOrdered className="w-4 h-4" />
            {t('printModal.queue')}
          </button>
          <button
            type="button"
            className={`flex-1 px-2 py-2 rounded-lg border text-sm flex items-center justify-center gap-1.5 transition-colors ${
              options.scheduleType === 'scheduled'
                ? 'bg-bambu-green border-bambu-green text-white'
                : 'bg-bambu-dark border-bambu-dark-tertiary text-bambu-gray hover:text-white'
            }`}
            aria-pressed={options.scheduleType === 'scheduled'}
            onClick={() => handleScheduleTypeChange('scheduled')}
          >
            <Calendar className="w-4 h-4" />
            {t('printModal.schedule')}
          </button>
        </div>
      </div>

      {/* Scheduled time input */}
      {options.scheduleType === 'scheduled' && (
        <div>
          <label className="block text-sm text-bambu-gray mb-1">{t('printModal.dateTime')}</label>
          <div className="ws-print-datetime flex gap-2">
            {/* Date input */}
            <div className="flex-1 relative">
              <input
                type="text"
                className={`w-full px-3 py-2 pr-10 bg-bambu-dark border rounded-lg text-white focus:outline-none ${
                  isDateValid && !pastDue
                    ? 'border-bambu-dark-tertiary focus:border-bambu-green'
                    : 'border-red-500'
                }`}
                aria-label={t('common.date')}
                aria-invalid={!isDateValid || pastDue}
                aria-describedby={errorId}
                value={dateValue}
                onChange={(e) => handleDateChange(e.target.value)}
                placeholder={getDatePlaceholder(dateFormat as DateFormat)}
              />
              <button
                type="button"
                onClick={openCalendar}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-bambu-gray hover:text-white"
                title={t('printModal.openCalendar')}
              >
                <Calendar className="w-4 h-4" />
              </button>
              {/* Hidden datetime-local anchored here so the native picker opens near the date field */}
              <input
                ref={hiddenInputRef}
                type="datetime-local"
                aria-label={t('printModal.dateTime')}
                className="absolute top-0 left-0 w-0 h-0 opacity-0 pointer-events-none"
                value={options.scheduledTime}
                onChange={e => chooseTime(e.target.value)}
                tabIndex={-1}
              />
            </div>
            {/* Time input */}
            <div className="w-32">
              <input
                type="text"
                className={`w-full px-3 py-2 bg-bambu-dark border rounded-lg text-white focus:outline-none ${
                  isTimeValid && !pastDue
                    ? 'border-bambu-dark-tertiary focus:border-bambu-green'
                    : 'border-red-500'
                }`}
                aria-label={t('common.time')}
                aria-invalid={!isTimeValid || pastDue}
                aria-describedby={errorId}
                value={timeValue}
                onChange={(e) => handleTimeChange(e.target.value)}
                placeholder={getTimePlaceholder(timeFormat as TimeFormat)}
              />
            </div>
          </div>
          {errorId && (
            <p id={errorId} role="status" className="mt-1 text-xs text-red-700 dark:text-red-400">
              {t(pastDue ? 'printModal.chooseFutureTime' : 'printModal.invalidDateTime')}
            </p>
          )}
          {inWorkspace && <div className="ws-schedule-shortcuts">
            {[1, 3, 6].map(hours => <button key={hours} type="button"
              onClick={() => chooseTime(toDateTimeLocalValue(new Date(Date.now() + hours * 3_600_000)))}>
              {t('time.inHours', { count: hours })}
            </button>)}
          </div>}
        </div>
      )}

      {!inWorkspace && labelField}

      {/* Their jobs always wait, so the checkbox would only mislead (#1620) */}
      {needsReview && (
        <p className="flex items-start gap-1.5 text-sm text-bambu-gray">
          <Hand className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
          {t('printModal.awaitingReviewNote')}
        </p>
      )}

      {/* Manual start */}
      {/* Queue and Schedule both: a job that waits for a manual start shows it,
          so switching it to Schedule can't keep the wait out of sight (#3819). */}
      {!needsReview && options.scheduleType !== 'asap' && (
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="requireManualStart"
            checked={options.requireManualStart}
            onChange={(e) => onChange({ ...options, requireManualStart: e.target.checked })}
            className="rounded border-bambu-dark-tertiary bg-bambu-dark text-bambu-green focus:ring-bambu-green"
          />
          <label htmlFor="requireManualStart" className="text-sm flex items-center gap-1 text-bambu-gray">
            <Hand className="w-3.5 h-3.5" />
            {t('printModal.requireManualStart')}
          </label>
        </div>
      )}

      {inWorkspace && !needsReview && !options.requireManualStart && (!materialIssue || options.scheduleType === 'queue') && timingHelp}

      {inWorkspace && (
        <button className="ws-print-extra-toggle" type="button" aria-expanded={expanded}
          aria-controls={optionsId} onClick={() => setOptionsOpen(!expanded)}>
          <ListOrdered size={16} />
          <span>
            {t('queue.bulkEdit.queueOptions')}
            {!expanded && activeOptions.length > 0 && <strong>{activeOptions.join(' · ')}</strong>}
          </span>
          {expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </button>
      )}
      <div id={optionsId} hidden={inWorkspace && !expanded} className="ws-print-extras space-y-4">
        {inWorkspace && labelField}

        {/* Require previous success */}
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="requirePrevious"
            checked={options.requirePreviousSuccess}
            onChange={(e) => onChange({ ...options, requirePreviousSuccess: e.target.checked })}
            className="rounded border-bambu-dark-tertiary bg-bambu-dark text-bambu-green focus:ring-bambu-green"
          />
          <label htmlFor="requirePrevious" className="text-sm text-bambu-gray">
            {t('printModal.requirePreviousSuccess')}
          </label>
        </div>

        {/* Auto power off */}
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="autoOffAfter"
            checked={options.autoOffAfter}
            onChange={(e) => onChange({ ...options, autoOffAfter: e.target.checked })}
            disabled={!canControlPrinter}
            className="rounded border-bambu-dark-tertiary bg-bambu-dark text-bambu-green focus:ring-bambu-green disabled:opacity-50"
          />
          <label htmlFor="autoOffAfter" className={`text-sm flex items-center gap-1 ${canControlPrinter ? 'text-bambu-gray' : 'text-bambu-gray/50'}`}>
            <Power className="w-3.5 h-3.5" />
            {t('printModal.autoOffAfter')}
          </label>
        </div>
      </div>

      {/* G-code injection */}
      {hasGcodeSnippets && (
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="gcodeInjection"
            checked={options.gcodeInjection}
            onChange={(e) => onChange({ ...options, gcodeInjection: e.target.checked })}
            className="rounded border-bambu-dark-tertiary bg-bambu-dark text-bambu-green focus:ring-bambu-green"
          />
          <label htmlFor="gcodeInjection" className="text-sm flex items-center gap-1 text-bambu-gray">
            <Code className="w-3.5 h-3.5" />
            {t('printModal.gcodeInjection', 'Inject auto-print G-code')}
          </label>
        </div>
      )}

      {/* Stagger start */}
      {showStagger && options.scheduleType !== 'queue' && (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="staggerEnabled"
              checked={options.staggerEnabled}
              onChange={(e) => onChange({ ...options, staggerEnabled: e.target.checked })}
              className="rounded border-bambu-dark-tertiary bg-bambu-dark text-bambu-green focus:ring-bambu-green"
            />
            <label htmlFor="staggerEnabled" className="text-sm flex items-center gap-1 text-bambu-gray">
              <Layers className="w-3.5 h-3.5" />
              {t('printModal.staggerPrinterStarts', 'Stagger printer starts')}
            </label>
          </div>

          {options.staggerEnabled && (
            <div className="ml-6 space-y-3">
              <div className="flex gap-3">
                <div className="flex-1">
                  <label className="block text-xs text-bambu-gray mb-1">{t('printModal.staggerGroupSize', 'Group size')}</label>
                  <NumberInput
                    min={1}
                    max={printerCount}
                    value={options.staggerGroupSize}
                    onChange={(v) => onChange({ ...options, staggerGroupSize: v })}
                    fallback={1}
                    className="w-full px-3 py-2 bg-bambu-dark border border-bambu-dark-tertiary rounded-lg text-white text-sm focus:outline-none focus:border-bambu-green"
                  />
                </div>
                <div className="flex-1">
                  <label className="block text-xs text-bambu-gray mb-1">{t('printModal.staggerInterval', 'Interval (min)')}</label>
                  <NumberInput
                    min={1}
                    max={60}
                    value={options.staggerIntervalMinutes}
                    onChange={(v) => onChange({ ...options, staggerIntervalMinutes: v })}
                    fallback={1}
                    className="w-full px-3 py-2 bg-bambu-dark border border-bambu-dark-tertiary rounded-lg text-white text-sm focus:outline-none focus:border-bambu-green"
                  />
                </div>
              </div>
              {printerCount > 0 && (() => {
                const groupCount = Math.ceil(printerCount / options.staggerGroupSize);
                const lastGroupSize = printerCount % options.staggerGroupSize;
                const totalMinutes = (groupCount - 1) * options.staggerIntervalMinutes;
                return (
                  <p className="text-xs text-bambu-gray">
                    {t('printModal.staggerPreview', '{{printers}} printers → {{groups}} groups of {{size}}, starting every {{interval}} min', {
                      printers: printerCount,
                      groups: groupCount,
                      size: options.staggerGroupSize,
                      interval: options.staggerIntervalMinutes,
                    })}
                    {lastGroupSize !== 0 && options.staggerGroupSize < printerCount
                      ? ` (${t('printModal.staggerLastGroup', 'last group: {{count}}', { count: lastGroupSize })})`
                      : ''}
                    {groupCount > 1
                      ? ` (${t('printModal.staggerTotal', 'total: {{minutes}} min', { minutes: totalMinutes })})`
                      : ''}
                  </p>
                );
              })()}
            </div>
          )}
        </div>
      )}

      {!inWorkspace && timingHelp}
    </div>
  );
}
