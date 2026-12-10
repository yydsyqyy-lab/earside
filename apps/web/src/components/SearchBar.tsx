import { Fragment, useEffect, useState, type KeyboardEvent, type RefObject } from 'react';
import { normalizeNickname } from '../../../../packages/core-models/src/index';
import type { RecentQuery } from '../lib/recentQueries';
import { IconSearch, IconX } from './Visuals';

interface SuggestionItem {
  nickname: string;
  count?: number;
  kind: 'recent' | 'matched';
}

interface SearchBarProps {
  value: string;
  onChange: (value: string) => void;
  onPick: (nickname: string) => void;
  onSubmit: () => void;
  suggestions: { nickname: string; count: number }[];
  recent: RecentQuery[];
  inputRef: RefObject<HTMLInputElement>;
  placeholder: string;
  searching: boolean;
  resultNormalized: string | null;
}

/**
 * 昵称检索框 + 建议胶囊。
 *
 * 建议区常驻一行，避免首次输入时列表跳动；
 * ↑↓ 在胶囊间移动，Enter 填入并检索，Esc 交给全局状态机。
 */
export function SearchBar({
  value,
  onChange,
  onPick,
  onSubmit,
  suggestions,
  recent,
  inputRef,
  placeholder,
  searching,
  resultNormalized,
}: SearchBarProps) {
  const [active, setActive] = useState(-1);
  const trimmed = value.trim();
  const normalized = normalizeNickname(trimmed);
  const recentItems: SuggestionItem[] = trimmed
    ? []
    : recent.slice(0, 4).map((item) => ({ nickname: item.nickname, kind: 'recent' }));
  // 服务端 120ms 防抖期间可能还是上一轮的列表，这里先按前缀过滤，避免显示不匹配的旧胶囊。
  const matchedItems: SuggestionItem[] = trimmed
    ? suggestions
        .filter((item) => normalizeNickname(item.nickname).startsWith(normalized))
        .map((item) => ({
          nickname: item.nickname,
          count: item.count,
          kind: 'matched',
        }))
    : [];
  const items = [...recentItems, ...matchedItems];
  const resultMatchesQuery = resultNormalized != null && resultNormalized === normalized;

  const hint = !trimmed
    ? '输入昵称开始检索'
    : searching && !resultMatchesQuery
      ? '检索中…'
      : resultMatchesQuery
        ? null
        : '没有匹配的昵称建议，按 Enter 检索';

  useEffect(() => {
    setActive(-1);
  }, [value, items.length]);

  useEffect(() => {
    if (active < 0) return;
    document
      .getElementById(`search-suggestion-${active}`)
      ?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [active]);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (items.length === 0) return;
      event.preventDefault();
      setActive((previous) => {
        if (previous < 0) return event.key === 'ArrowDown' ? 0 : items.length - 1;
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        return (previous + delta + items.length) % items.length;
      });
      return;
    }

    if (event.key === 'Enter') {
      event.preventDefault();
      if (active >= 0 && items[active]) onPick(items[active].nickname);
      else onSubmit();
    }
  };

  return (
    <>
      <div className="search">
        <IconSearch size={18} />
        <input
          ref={inputRef}
          className="search__input"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          role="combobox"
          aria-label="昵称"
          aria-expanded={items.length > 0}
          aria-controls="search-suggestions"
          aria-autocomplete="list"
          aria-activedescendant={active >= 0 ? `search-suggestion-${active}` : undefined}
        />
        {value && (
          <button
            type="button"
            className="search__clear"
            onClick={() => {
              onChange('');
              inputRef.current?.focus();
            }}
            title="清空"
            aria-label="清空"
          >
            <IconX size={14} />
          </button>
        )}
        <span className="search__hint">Ctrl K</span>
      </div>

      <div className="suggestions" id="search-suggestions" role="listbox" aria-label="检索建议">
        {items.length === 0 ? (
          hint && <span className="suggestions__hint">{hint}</span>
        ) : (
          items.map((item, index) => (
            <Fragment key={`${item.kind}-${item.nickname}`}>
              {index === 0 && recentItems.length > 0 && (
                <span className="suggestions__label" role="presentation">
                  最近
                </span>
              )}
              {index === 0 && matchedItems.length > 0 && (
                <span className="suggestions__label" role="presentation">
                  匹配
                </span>
              )}
              <button
                id={`search-suggestion-${index}`}
                type="button"
                role="option"
                aria-selected={active === index}
                tabIndex={-1}
                className={`chip ${item.kind === 'recent' ? 'chip--recent' : ''} ${
                  active === index ? 'is-active' : ''
                }`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onPick(item.nickname)}
                aria-label={
                  item.count == null ? item.nickname : `${item.nickname}，${item.count} 条`
                }
              >
                {item.kind === 'recent' && <span aria-hidden="true">↺</span>}
                {item.nickname}
                {item.count != null && <small>{item.count}</small>}
              </button>
            </Fragment>
          ))
        )}
      </div>
    </>
  );
}
