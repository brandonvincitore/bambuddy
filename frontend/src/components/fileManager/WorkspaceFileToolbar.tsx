import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowDownUp, CheckSquare, ChevronDown, Filter, Search, X } from 'lucide-react';
import type { FileFilterOptions, FileSortOptions, SortDirection, SortField } from '../../pages/fileManager/filterSort';

interface Props {
  filters: FileFilterOptions;
  changeFilters: (patch: Partial<FileFilterOptions>) => void;
  sort: FileSortOptions;
  changeSort: (field: SortField, direction: SortDirection) => void;
  showModified: boolean;
  toggleModified: () => void;
  fileTypes: string[];
  users?: { id: number; username: string }[];
  includingSubfolders: boolean;
  matching: number;
  total: number;
  clear: () => void;
  selectAll?: () => void;
}

// A single sort picker names the outcome. Both parts of the saved preference
// are still shared with the full file manager.
export function WorkspaceFileToolbar({
  filters, changeFilters, sort, changeSort, showModified, toggleModified,
  fileTypes, users, includingSubfolders, matching, total, clear, selectAll,
}: Props) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const usersId = useId();
  const { query, filterType, filterUsername, printedOnly, slicedOnly } = filters;
  const active = [filterType !== 'all', filterUsername.trim(), printedOnly, slicedOnly].filter(Boolean).length;
  const options: [SortField, SortDirection, string][] = [
    ['date', 'desc', t('archives.sortNewest')],
    ['date', 'asc', t('archives.sortOldest')],
    ['prints', 'desc', t('fileManager.sortMostPrinted')],
    ['prints', 'asc', t('fileManager.sortLeastPrinted')],
    ['name', 'asc', t('printers.locations.sortNameAsc')],
    ['name', 'desc', t('printers.locations.sortNameDesc')],
    ['size', 'desc', t('archives.sortLargest')],
    ['size', 'asc', t('archives.sortSmallest')],
    ['type', 'asc', `${t('common.type')} · ${t('common.ascending')}`],
    ['type', 'desc', `${t('common.type')} · ${t('common.descending')}`],
  ];
  // The options stay in place while changing folder, tag or search scope.
  // An active type must stay removable even if the new results lack it.
  const types = filterType === 'all' || fileTypes.includes(filterType) ? fileTypes : [filterType, ...fileTypes];
  return (
    <div className="ws-library-toolbar" onKeyDown={event => {
      if (expanded && event.key === 'Escape') {
        event.stopPropagation();
        setExpanded(false);
        trigger.current?.focus();
      }
    }}>
      <div className="ws-library-search">
        <Search size={17} aria-hidden />
        <input ref={search} type="search" placeholder={t('fileManager.searchFiles')} aria-label={t('fileManager.searchFiles')}
          value={query ?? ''} onChange={event => changeFilters({ query: event.target.value })} />
        {query && (
          <button type="button" aria-label={t('common.clear')} onClick={() => {
            changeFilters({ query: '' });
            search.current?.focus();
          }}>
            <X size={16} aria-hidden />
          </button>
        )}
      </div>
      <button ref={trigger} type="button" className="ws-library-refine"
        aria-controls={panelId} aria-expanded={expanded} onClick={() => setExpanded(open => !open)}>
        <Filter size={15} aria-hidden />{t('printers.toolbar.filters')}
        {active > 0 && <span>{active}</span>}
      </button>
      <label className="ws-library-sort">
        <ArrowDownUp size={15} aria-hidden />
        <span aria-hidden>{options.find(([field, dir]) => field === sort.sortField && dir === sort.sortDirection)?.[2]}</span>
        <select aria-label={t('archives.sortBy')} value={`${sort.sortField}-${sort.sortDirection}`}
          onChange={event => {
            const choice = options.find(([field, direction]) => `${field}-${direction}` === event.target.value);
            if (choice) changeSort(choice[0], choice[1]);
          }}>
          {options.map(([field, direction, label]) => (
            <option key={field + direction} value={`${field}-${direction}`}>{label}</option>
          ))}
        </select>
        <ChevronDown size={15} aria-hidden />
      </label>
      {selectAll && (
        <button type="button" className="ws-library-select" onClick={selectAll}>
          <CheckSquare size={16} aria-hidden />{t('fileManager.selectAll')}
        </button>
      )}
      <div id={panelId} hidden={!expanded} className="ws-library-options">
        <select aria-label={t('common.type')} value={filterType} onChange={event => changeFilters({ filterType: event.target.value })}>
          <option value="all">{t('fileManager.allTypes')}</option>
          {types.map(type => <option key={type} value={type}>{type.toUpperCase()}</option>)}
        </select>
        {users && (
          <>
            <input type="search" list={usersId} value={filterUsername}
              placeholder={t('fileManager.filterByUser')} aria-label={t('fileManager.filterByUser')}
              onChange={event => changeFilters({ filterUsername: event.target.value })} />
            <datalist id={usersId}>
              {users.map(user => <option key={user.id} value={user.username} />)}
            </datalist>
          </>
        )}
        <label>
          <input type="checkbox" checked={!!printedOnly} onChange={event => changeFilters({ printedOnly: event.target.checked })}/>
          {t('archives.page.collections.printed')}
        </label>
        <label>
          <input type="checkbox" checked={!!slicedOnly} onChange={event => changeFilters({ slicedOnly: event.target.checked })}/>
          {t('archives.page.fileTypeSliced')}
        </label>
        <label>
          <input type="checkbox" checked={showModified} onChange={toggleModified} />
          {t('fileManager.showModified')}
        </label>
      </div>
      {(!!query?.trim() || active > 0) && (
        <div className="ws-library-results">
          <span role="status">
            {t('fileManager.resultsCount', { showing: matching, total })}
            {includingSubfolders && ` · ${t('fileManager.searchSubfoldersHint')}`}
          </span>
          {matching > 0 && <button type="button" onClick={clear}>{t('fileManager.clearFilters')}</button>}
        </div>
      )}
    </div>
  );
}
