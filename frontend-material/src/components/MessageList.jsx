import { MessageTags } from '../tags/TagControls.jsx';
import MessageClassification from './MessageClassification.jsx';
import { useMessageMetadata } from '../hooks/useMessageMetadata.js';
import { createPortal } from 'react-dom';
import MailboxToolbar from '../material/MailboxToolbar.jsx';
import { useMenuFocus } from '../material/useMenuFocus.js';
import { spamFolderPaths, selectionSpamAction } from '../utils/spamFolders.js';
import { loadAccountFolders } from '../hooks/useAccountFolders.js';
import { descaleCss } from '../utils/uiScaleCss.js';
import { MaterialProgress } from '../material/controls.jsx';
import MaterialDialog from '../material/MaterialDialog.jsx';
import { MaterialIcon } from '../material/controls.jsx';
import { MaterialButton, MaterialInput } from '../material/controls.jsx';
import { Fragment, useEffect, useLayoutEffect, useRef, useCallback, useMemo, useState } from 'react';
import AccountMark from './AccountMark.jsx';
import { useTranslation } from 'react-i18next';
import { useStore, selectSelectedMessageMid, selectSelectedMessageAccountId } from '../store/index.js';
import { api } from '../utils/api.js';
import { LAYOUTS } from '../layouts.js';
import { senderColor } from '../themes.js';
import { useMobile, useCoarsePointer } from '../hooks/useMobile.js';
import { isAccountInUnifiedInbox } from '../utils/unifiedInbox.js';
import { shouldSyncFolder, folderSyncKey } from '../utils/folderSync.js';
import { resolveThreadMessages } from '../utils/threadActions.js';
import { keepDraftsApart, snoozeCompanions } from '../utils/conversationActions.js';
import { unreadDeltaByAccount } from '../utils/countSnapshots.js';
import { splitDraftSignature } from '../utils/draftSignature.js';
import { draftAttachmentFields } from '../utils/openSavedDraft.js';
import { useSwipeRow, isTouchContextMenu } from '../hooks/useSwipeRow.js';
import { useHoverPrefetch, useVisiblePreviews } from '../hooks/useHoverPrefetch.js';
import ContextMenu from './ContextMenu.jsx';
import RowHoverActions from './RowHoverActions.jsx';
import { StarIcon } from './MessageActions.jsx';
import ScheduledList from './ScheduledList.jsx';
import { SCHEDULED_VIEW } from '../utils/scheduledCompose.js';
import { applyListOrder, isSortableList, isStarredRow, listOrderFor } from '../utils/listSort.js';
import ListSortSettings, { listOrderLabel } from '../material/ListSortSettings.jsx';
import { useListFirst } from '../hooks/useListFirst.js';
import GtdTabList from './GtdTabList.jsx';
import { useUiScale, descale } from '../hooks/useUiScale.js';
import { pickerKeyDown } from '../utils/pickerKeys.js';
import {
  gtdActiveForContext, buildGtdDisplaySections, GTD_COLORS, GTD_CHIP_BG, sectionBadge, isSelectedRow,
} from '../utils/gtd.js';
import { formatDate, formatDateTime, formatSnoozeUntil } from '../utils/formatDate.js';
import { SNOOZED_FOLDER, unsnooze, changeSnooze, refreshCounts } from '../utils/snoozeActions.js';
import { isRoleView, listFolderScope, ROLE_VIEW_LABELS } from '../utils/roleViews.js';
import { isThreadedList, listRowKey, uniqueListRows } from '../utils/listRows.js';
import { advanceSelectionAfterRemoval, registerRowOpener } from '../utils/listSelection.js';
import { pickMessageReplyAlias, resolveReplyRecipients, openReplyFromMessage, openForwardFromMessage, openForwardAsAttachmentFromMessage } from '../utils/composeFromMessage.js';
import { selectedMessage, markMessageUnread } from '../utils/messageHotkeys.js';
import { cancelScheduledMarkRead, cancelScheduledMarkReadFor, scheduleMarkReadTimer } from '../utils/markRead.js';
import { saveSenderCategory } from '../utils/senderCategory.js';
import SenderAvatarImage from './SenderAvatarImage.jsx';
import FolderPathLabel from './FolderPathLabel.jsx';
import {
  folderDisplayName, folderDisplayNameForPath, folderRole, buildMovePickerSections, movePickerSectionHeading,
  movePickerFoldersEmpty, runMovePickerAction,
} from '../utils/folderDisplay.js';
import { usePluginCollected } from '../plugins/PluginSlot.jsx';
import SpamBadge from './SpamBadge.jsx';
import ReplyDraftIndicator from './ReplyDraftIndicator.jsx';
import { PluginSlot } from '../plugins/PluginSlot.jsx';
import SpamExplainModal from './SpamExplainModal.jsx';
import { shortcutBus } from '../utils/shortcutBus.js';
import { createLatestRequest } from '../utils/latestRequest.js';
import { refreshListWindow, createTrailingRefresh } from '../utils/listRefresh.js';
import { applyReadGuard as guardReads, clearReadGuard, failMarkRead, setPending, settleMarkRead } from '../utils/pendingReads.js';
import { readIntentSince, releaseReadIntent, reserveReadIntent } from '../utils/readOrder.js';
import { applyDeleteGuard, clearDeleteGuard, clearPendingDelete, holdRemoval, setCompletedDelete, setPendingDelete, threadDeleteGuardKey } from '../utils/pendingDeletes.js';
import {
  archiveInChunks,
  archiveTargetGroupsForRows,
  archiveTargetsForFolder,
  archiveViewKey,
  currentThreadLoadVersion,
  findVisibleArchiveMessage,
  invalidateThreadLoad,
  isCurrentThreadLoad,
  unreadCountsByAccount,
} from '../utils/threadedArchive.js';
import { createUndoableCommit, holdUndoable, isUndoAvailable, releaseUndoable, UNDO_COMMIT_DELAY_MS } from '../utils/undoableAction.js';
import { resolveConversationSelection, selectListedMessage } from '../utils/conversation.js';

// Folder icon for move picker
function FolderIcon({ specialUse, size = 13 }) {
  const s = (specialUse || '').toLowerCase();
  if (s.includes('sent'))   return <MaterialIcon name="send" size={size} />;
  if (s.includes('trash'))  return <MaterialIcon name="delete" size={size} />;
  if (s.includes('draft'))  return <MaterialIcon name="edit" size={size} />;
  if (s.includes('spam') || s.includes('junk')) return <MaterialIcon name="shield" size={size} />;
  return <MaterialIcon name="folder" size={size} />;
}


function restoreMessagesIfViewCurrent(viewKey, currentViewKeyRef, messages) {
  if (currentViewKeyRef.current === viewKey) useStore.getState().restoreMessages(messages);
}

function scrollBehavior() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
}

// After a manual sync, when to reload the list if the socket has not said the sync finished.
const MANUAL_SYNC_FALLBACK_MS = [5000, 15000];

const SWIPE_ACTIONS = {
  archive: { color: 'var(--amber, #d97706)' },
  delete: { color: 'var(--red, #ef4444)' },
  star: { color: 'var(--amber, #d97706)' },
  markRead: { color: 'var(--accent)' },
  reply: { color: 'var(--green, #22c55e)' },
  replyAll: { color: '#3b82f6' },
  snooze: { color: '#8b5cf6' },
  disabled: { color: 'transparent' },
};

function getSwipeActionView(action, message, t, unreadCount = null) {
  const unread = unreadCount != null ? unreadCount > 0 : !message.is_read;
  if (action === 'archive') return { label: t('message.archive'), color: SWIPE_ACTIONS.archive.color, icon: 'archive' };
  if (action === 'delete') return { label: t('contextMenu.delete'), color: SWIPE_ACTIONS.delete.color, icon: 'delete' };
  if (action === 'star') return { label: isStarredRow(message) ? t('messageList.swipeUnstar') : t('messageList.swipeStar'), color: SWIPE_ACTIONS.star.color, icon: 'star' };
  if (action === 'markRead') return { label: unread ? t('contextMenu.markRead') : t('contextMenu.markUnread'), color: SWIPE_ACTIONS.markRead.color, icon: unread ? 'unread' : 'read' };
  if (action === 'reply') return { label: t('message.reply'), color: SWIPE_ACTIONS.reply.color, icon: 'reply' };
  if (action === 'replyAll') return { label: t('message.replyAll'), color: SWIPE_ACTIONS.replyAll.color, icon: 'replyAll' };
  if (action === 'snooze') return { label: t('contextMenu.snooze.label'), color: SWIPE_ACTIONS.snooze.color, icon: 'snooze' };
  return null;
}

function SwipeActionSvg({ icon, fill = 'none' }) {
  if (icon === 'snooze') return <MaterialIcon name="schedule" />;
  if (icon === 'delete') return <MaterialIcon name="delete" />;
  if (icon === 'star') return <MaterialIcon name="star" style={{ fontVariationSettings: `'FILL' ${fill === 'none' ? 0 : 1}` }} />;
  if (icon === 'markRead') return <MaterialIcon name="drafts" />;
  if (icon === 'unread') return <MaterialIcon name="drafts" />;
  if (icon === 'read') return <MaterialIcon name="mark_email_unread" />;
  if (icon === 'reply') return <MaterialIcon name="reply" />;
  if (icon === 'replyAll') return <MaterialIcon name="reply_all" />;
  return <MaterialIcon name="archive" />;
}

function SwipeBackground({ side, actionView, innerRef }) {
  if (!actionView) return null;
  const isLeft = side === 'left';
  return (
    <div ref={innerRef} style={{
      position: 'absolute', [isLeft ? 'left' : 'right']: 0, top: 0, bottom: 0, width: '50%',
      background: actionView.color,
      display: 'none', alignItems: 'center', justifyContent: isLeft ? 'flex-start' : 'flex-end',
      paddingLeft: isLeft ? 20 : undefined, paddingRight: isLeft ? undefined : 20, gap: 6,
    }}>
      {isLeft && <SwipeActionSvg icon={actionView.icon} fill={actionView.fill} />}
      <span style={{ color: 'white', fontSize: 'var(--md-sys-typescale-body-small-size)', fontWeight: 600 }}>{actionView.label}</span>
      {!isLeft && <SwipeActionSvg icon={actionView.icon} fill={actionView.fill} />}
    </div>
  );
}

// The center column: a mailbox's messages, or the Scheduled view (#543, design 5.2), whose rows are
// not messages and which has a list of its own. It has no account selected, so its id cannot be a
// folder's.
export default function MessageList({ searchHost = null } = {}) {
  const scheduledView = useStore(s => s.selectedAccountId === null && s.selectedFolder === SCHEDULED_VIEW);
  return scheduledView ? <ScheduledList /> : <MailboxList searchHost={searchHost} />;
}

const SEARCH_OPERATOR_PATTERN = /(-?)\b(from|to|subject|has|is|after|before|in):("([^"]*)"|(\S+))/gi;
function queryNamesSearchFolder(query) {
  for (const match of String(query || '').matchAll(SEARCH_OPERATOR_PATTERN)) {
    const value = (match[4] !== undefined ? match[4] : match[5] || '').trim();
    if (match[2].toLowerCase() === 'in' && value) return true;
  }
  return false;
}

// Whether the server leaves the open folder out of an all-folder search. The search route drops
// Trash from every all-folder search (shouldExcludeTrashFromSearch, trashFolderExclusionCondition),
// so "Search all folders" offered from Trash would empty the results. The rule is the route's own:
// the \Trash-flagged folder, or one named with "trash" or "deleted". A folder that is Trash only by
// the account's folder mapping stays searched, so it keeps the button.
function allFolderSearchSkips(folder, path) {
  if (String(folder?.special_use ?? '').toLowerCase() === '\\trash') return true;
  const name = String(folder?.name ?? path ?? '').toLowerCase();
  return name.includes('trash') || name.includes('deleted');
}

function MailboxList({ searchHost }) {
  const { t } = useTranslation();
  const uiScale = useUiScale();
  const {
    selectedAccountId, selectedFolder, messages, setMessages,
    appendMessages, messagesTotal, setMessagesTotal,
    setMessagesOffset, hasMoreMessages, setHasMoreMessages,
    loadingMessages, setLoadingMessages, selectedMessageId, lastViewedMessageId,
    updateMessage, updateMessages, removeMessage, removeMessages,
    decrementUnread, incrementUnread, addNotification,
    searchQuery, setSearchQuery, setIsSearching, mobileSearchOpen, setMobileSearchOpen,
    searchResults, setSearchResults, openCompose, accountsReady, accounts,
    messagesRefreshToken, layout, setLayout, pageSize, setPageSize, scrollMode,
    setMobileSidebarOpen, mobileSidebarOpen, showContacts, showAdmin, composing, unreadCounts,
    threadedView: threadedSetting, expandedThreadId, setExpandedThreadId,
    threadMessages, setThreadMessages, clearThreadMessages, loadingThread, setLoadingThread,
    hoverQuickActions, hoverActionSet, showMobileAvatars, showMessagePreviews,
    swipeActions,
    folders, favoriteFolders, recentFolders, addFavoriteFolder, removeFavoriteFolder, setSelectedAccount,
    categorizationEnabled, categoryCounts, categoryTotals, setCategoryCounts, adjustCategoryCount,
    markReadBehavior, markReadDelay,
    searchAllFolders, setSearchAllFolders,
    activeGtdTab, setActiveGtdTab, gtdSections, enabledPlugins,
    openMessageWindow, setFolders, roleViewFolders, setRoleViewFolders,
  } = useStore();
  // GTD's UI surfaces (pills, rail, per-row "done") gate on the GTD plugin being activated for the
  // user, on top of each account's gtd_enabled — deactivating hides them entirely.
  const gtdPluginActive = enabledPlugins.includes('gtd');
  // RFC message_id of the open message, so a row highlights when it is a different DB copy
  // of the selected message (multi-folder model) — e.g. the inbox copy of a GTD sidebar click.
  const selectedMid = useStore(selectSelectedMessageMid);
  const selectedAcct = useStore(selectSelectedMessageAccountId);

  const isMobile = useMobile();
  // Touch rows (#873): swipe actions and long-press selection instead of drag-and-drop. Phones
  // get them through isMobile; a tablet at desktop width gets them through its touch pointer.
  const coarsePointer = useCoarsePointer();
  const touchRows = isMobile || coarsePointer;
  // Auto-spam explain modal target (opened from the badge on a row).
  const [spamExplainMessageId, setSpamExplainMessageId] = useState(null);
  const isUnified = selectedAccountId === null;
  // The Snoozed view (#269): an account's Snoozed folder, or with no account every account's.
  const isSnoozedView = selectedFolder === SNOOZED_FOLDER;
  // This folder's order (#528, #196). Kept as a string so the list reloads when it changes, not
  // on every new object.
  const listOrderKey = useStore(s => JSON.stringify(listOrderFor(s.listSort, selectedAccountId, selectedFolder)));
  const listOrder = useMemo(() => JSON.parse(listOrderKey), [listOrderKey]);
  // Sent, Drafts or Archive across All Inboxes' accounts (#856, utils/roleViews.js).
  const isRoleViewList = isUnified && isRoleView(selectedFolder);
  // The folder the list's actions take copies from: a path, or in a role view a test, each
  // account's folder being its own (utils/roleViews.js listFolderScope).
  const listFolder = useMemo(
    () => listFolderScope({ selectedAccountId, selectedFolder, roleViewFolders }),
    [selectedAccountId, selectedFolder, roleViewFolders],
  );
  // The guard that hides a conversation row while an action takes it, matched to the row as
  // applyDeleteGuard reads it: in a role view by the row's own folder and account.
  const threadGuardKey = useCallback((threadId, row) => (isRoleViewList
    ? threadDeleteGuardKey(threadId, row?.folder, row?.account_id)
    : threadDeleteGuardKey(threadId, listFolder, selectedAccountId)), [isRoleViewList, listFolder, selectedAccountId]);
  // The Snoozed view lists single messages, each with when it comes back, and the server never
  // groups it; drawn as conversation rows it showed unread mail as read and repeated row keys.
  const threadedView = threadedSetting && !isSnoozedView;
  const selectedAccount = accounts.find(a => a.id === selectedAccountId);
  const unifiedInboxAccountKey = accounts
    .filter(isAccountInUnifiedInbox)
    .map(account => account.id)
    .join(',');
  // Search is scoped to the current folder unless we're in the unified view or the
  // user toggled "search all folders". An in: operator in the query overrides this
  // server-side. undefined = search all folders.
  const searchFolder = (!isUnified && !searchAllFolders) ? selectedFolder : undefined;
  const searchPageSize = Math.max(1, Math.min(Number(pageSize) || 50, 200));

  const currentLayout = LAYOUTS[layout] || LAYOUTS.comfortable;
  const isColumn = currentLayout.direction === 'column';
  const listFirst = useListFirst();
  // List first has no fixed width (null): it is the widest list, not a narrow one.
  const isNarrow = !isColumn && currentLayout.listWidth != null && currentLayout.listWidth <= 260;

  // Apply the optimistic delete and read guards to a batch of messages from the server
  // (utils/pendingDeletes.js, utils/pendingReads.js), against the rows shown now.
  const applyReadGuard = useCallback((msgs) => {
    const { messages: listed, searchResults } = useStore.getState();
    return guardReads(applyDeleteGuard(msgs), [...listed, ...searchResults]);
  }, []);

  const [unreadOnly, setUnreadOnly] = useState(false);
  const [activeCategory, setActiveCategory] = useState('primary');
  // The category tab and unread filter are this list's own state; the store keys an Undo by them
  // too, so a message goes back only into the tab it left (#630).
  useEffect(() => {
    useStore.setState({ listFilter: `${activeCategory || ''}|${unreadOnly ? 'unread' : 'all'}` });
  }, [activeCategory, unreadOnly]);
  const [currentPage, setCurrentPage] = useState(1);
  const currentPageRef = useRef(1);
  const archiveViewKeyRef = useRef(null);
  const [syncing, setSyncing] = useState(false);
  const [folderSyncing, setFolderSyncing] = useState(false);
  const [showScrollTop, setShowScrollTop] = useState(false);
  const [listScrolled, setListScrolled] = useState(false);
  const threadLoadVersionsRef = useRef(new Map());
  const archiveVisibleMessageRef = useRef(null);
  const [pullDistance, setPullDistance] = useState(0);
  const pullStartXRef = useRef(null);
  const pullStartYRef = useRef(null);
  const pullDirectionRef = useRef(null);
  const pullDistRef = useRef(0);
  const handleSyncRef = useRef(null);
  // When the socket last said a sync finished (mailflow:sync_done), for a manual sync to tell
  // whether its answer came.
  const lastSyncDoneAtRef = useRef(0);
  const [contextMenu, setContextMenu] = useState(null); // { x, y, message, defaultMoveView?, defaultSnoozeView? }
  const [searchFocused, setSearchFocused] = useState(false);
  const [searchHasMore, setSearchHasMore] = useState(false);
  const [searchLoadingMore, setSearchLoadingMore] = useState(false);
  const searchFetchedOffsetRef = useRef(0);
  const listRef = useRef(null);
  const searchInputRef = useRef(null); // for focusSearch shortcut
  const mobileSearchOrigin = useRef(null);
  useEffect(() => {
    if (isMobile && searchQuery.trim() && !mobileSearchOpen) setMobileSearchOpen(true);
  }, [isMobile, searchQuery, mobileSearchOpen, setMobileSearchOpen]);
  useLayoutEffect(() => {
    if (isMobile && mobileSearchOpen && !useStore.getState().selectedMessageId) {
      searchInputRef.current?.focus({ preventScroll: true });
    }
  }, [isMobile, mobileSearchOpen]);
  useLayoutEffect(() => {
    if (!isMobile || !listRef.current) return;
    const scope = JSON.stringify([selectedAccountId, selectedFolder, activeCategory, unreadOnly, currentPage]);
    if (mobileSearchOpen && mobileSearchOrigin.current?.scope !== scope) {
      mobileSearchOrigin.current = { scope, top: listRef.current.scrollTop, query: '' };
    }
    const origin = mobileSearchOrigin.current;
    if (!origin) return;
    const query = searchQuery.trim();
    if (origin.scope === scope && (!mobileSearchOpen || origin.query !== query)) {
      listRef.current.scrollTop = mobileSearchOpen && query ? 0 : origin.top;
    }
    origin.query = query;
    if (!mobileSearchOpen) mobileSearchOrigin.current = null;
  }, [isMobile, mobileSearchOpen, searchQuery, selectedAccountId, selectedFolder, activeCategory, unreadOnly, currentPage]);
  const closeMobileSearch = () => {
    setMobileSearchOpen(false);
    if (window.history.state?.mailflow === 'search') window.history.back();
  };
  // Escape hands the keyboard back to the app (#866): the search keeps its query and results, so
  // j and k move through them. Kept from the list's own Escape, which would clear a selection.
  const leaveSearchOnEscape = (e) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    e.currentTarget.blur();
  };
  const pendingDeleteTimers = useRef(new Map()); // id/thread key -> pending delete metadata
  const recentMessageOpenUntilRef = useRef(0);
  const deferredRefreshTimerRef = useRef(null);
  // When each folder was last pulled from IMAP, keyed by account+folder. Drives the
  // interval in shouldSyncFolder, which is what stops an on-open sync looping against the
  // mailflow:refresh that its own sync_complete triggers.
  const folderSyncedAtRef = useRef(new Map());

  // Bulk selection state
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [selectionModeActive, setSelectionModeActive] = useState(false);
  const [showFolderPicker, setShowFolderPicker] = useState(false);
  const [showBulkMore, setShowBulkMore] = useState(false);
  const bulkMoreRef = useRef(null);
  const [pickerFolders, setPickerFolders] = useState([]);
  const [pickerLoading, setPickerLoading] = useState(false);
  const [pickerSearch, setPickerSearch] = useState('');
  const folderPickerRef = useRef(null);
  const pickerMenuRef = useRef(null);
  const [pickerPos, setPickerPos] = useState(null);
  // Tracks the index of the last toggled row for shift-click range selection
  const lastSelectIdxRef = useRef(-1);

  useEffect(() => { currentPageRef.current = currentPage; }, [currentPage]);
  useEffect(() => { setActiveCategory('primary'); setActiveGtdTab(null); }, [selectedAccountId, selectedFolder, setActiveGtdTab]);
  useEffect(() => {
    const markOpening = () => {
      recentMessageOpenUntilRef.current = Date.now() + 1500;
    };
    window.addEventListener('mailflow:message-opening', markOpening);
    return () => window.removeEventListener('mailflow:message-opening', markOpening);
  }, []);
  const searchTimer = useRef(null);

  // Category tab scroll arrows
  const catScrollRef = useRef(null);
  const [catScrollEdges, setCatScrollEdges] = useState({ left: false, right: false });
  const updateCatScrollEdges = useCallback(() => {
    const el = catScrollRef.current;
    if (!el) return;
    const overflow = el.scrollWidth > el.clientWidth + 1;
    const left = overflow && el.scrollLeft > 1;
    const right = overflow && el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setCatScrollEdges(previous => previous.left === left && previous.right === right ? previous : { left, right });
  }, []);
  useEffect(() => {
    const el = catScrollRef.current;
    if (!el) return;
    updateCatScrollEdges();
    const onWheel = (event) => {
      if (event.ctrlKey || event.deltaX || !event.deltaY || el.scrollWidth <= el.clientWidth + 1) return;
      // Keep native horizontal trackpad scrolling and pinch zoom; map ordinary wheel input.
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientWidth : 1;
      event.preventDefault();
      el.scrollLeft += event.deltaY * unit;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    const observer = new ResizeObserver(updateCatScrollEdges);
    observer.observe(el);
    return () => {
      observer.disconnect();
      el.removeEventListener('wheel', onWheel);
    };
  }, [activeCategory, selectedAccountId, selectedFolder, categorizationEnabled, selectedAccount?.categorization_enabled,
    isMobile, searchQuery, categoryCounts, categoryTotals, gtdPluginActive, updateCatScrollEdges]);

  // GTD surfaces (pills + tab list) apply when GTD is enabled for the context.
  const gtdActive = gtdActiveForContext(accounts, selectedAccountId, gtdPluginActive);
  // While a GTD tab is selected the list body shows that section instead of the
  // folder listing. Same visibility envelope as the tab strip (INBOX, no search).
  const showGtdTab = gtdActive && !!activeGtdTab && selectedFolder === 'INBOX' && !searchQuery.trim();
  const sortable = isSortableList({ accountId: selectedAccountId, folder: selectedFolder, searchQuery, gtdTab: showGtdTab });
  // Unread badge per GTD tab, from the shared sections store (Waiting merged).
  const gtdTabUnread = (() => {
    const map = {};
    for (const s of buildGtdDisplaySections(gtdSections)) map[s.key] = s.unread;
    return map;
  })();

  // Fetch unread counts per category for the tab bar badges.
  // Re-fetches whenever the account/folder changes or new mail arrives.
  const categorizationActive = categorizationEnabled || (!isUnified && selectedAccount?.categorization_enabled);
  archiveViewKeyRef.current = archiveViewKey({
    selectedAccountId,
    selectedFolder,
    searchQuery,
    threadedView,
    unreadOnly,
    activeCategory,
    currentPage,
    searchAllFolders,
    activeGtdTab,
    pageSize,
    scrollMode,
    categorizationEnabled,
    accountCategorizationEnabled: selectedAccount?.categorization_enabled,
    unifiedInboxAccountKey,
    showGtdTab,
  });
  useEffect(() => {
    if (!categorizationActive || selectedFolder !== 'INBOX') {
      setCategoryCounts({}, {});
      return;
    }
    let cancelled = false;
    let timer = null;
    const params = selectedAccountId ? { accountId: selectedAccountId } : {};
    // A reply for an account or user no longer showing is dropped: the effect has re-run since.
    const load = () => api.getCategoryCounts(params)
      .then(data => { if (!cancelled) setCategoryCounts(data.counts || {}, data.totals || {}); })
      .catch(() => {});
    load();
    // Totals change with what changes the list: new mail, moves and deletes here or on another
    // device, sync (#597). A burst of refreshes asks once.
    const onRefresh = () => { clearTimeout(timer); timer = setTimeout(load, 400); };
    window.addEventListener('mailflow:refresh', onRefresh);
    return () => { cancelled = true; clearTimeout(timer); window.removeEventListener('mailflow:refresh', onRefresh); };
  }, [categorizationActive, selectedAccountId, selectedFolder, messagesRefreshToken, unifiedInboxAccountKey, setCategoryCounts]);

  // Bumped by every new search, by clearing the query, and by a change of account or folder, so a
  // response (or a page of more results) that arrives after any of them is dropped (#592).
  const searchSeq = useRef(0);
  // Bumped whenever the list is replaced by a fresh first page (folder, filter or page change).
  // A next page still in flight from before belongs to the old list and is dropped.
  const listGenRef = useRef(0);
  const isSearching = useStore(s => s.isSearching);
  const refreshRequestRef = useRef(null);
  if (refreshRequestRef.current === null) refreshRequestRef.current = createLatestRequest();
  const trailingRefreshRef = useRef(null);
  if (trailingRefreshRef.current === null) trailingRefreshRef.current = createTrailingRefresh();
  // Bumped to force the search effect to re-run (e.g. after rules move messages) so an
  // active search snapshot drops messages that no longer match. See #223.
  const [searchReloadToken, setSearchReloadToken] = useState(0);
  // Server/network failure of the active search (e.g. rate-limit 429). Shown in
  // the empty state instead of a misleading "no results".
  const [searchError, setSearchError] = useState(null);

  // Ref that always holds the latest values needed by shortcut handlers.
  // Updated synchronously on every render so handlers are never stale.
  const scRef = useRef({});
  scRef.current = { messages, selectedIds, setSelectedIds, updateMessage, decrementUnread, addNotification };
  const tRef = useRef(t);
  useEffect(() => { tRef.current = t; }, [t]);

  // Clear selection whenever the message list resets (nav, folder change, etc.)
  useEffect(() => {
    setSelectedIds(new Set());
    setSelectionModeActive(false);
    setShowFolderPicker(false);
    setShowBulkMore(false);
    lastSelectIdxRef.current = -1;
  }, [messagesRefreshToken]);

  const selectionPopupOpen = useRef(false);
  selectionPopupOpen.current = showFolderPicker || showBulkMore;
  // Escape clears selection; click-outside closes folder picker
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') {
        const closingMenu = selectionPopupOpen.current;
        setShowFolderPicker(false);
        setShowBulkMore(false);
        if (closingMenu) return;
        setSelectedIds(new Set());
        setSelectionModeActive(false);
      }
    };
    const onPointer = (e) => {
      if (!bulkMoreRef.current?.contains(e.target) && !e.target.closest?.('[data-bulk-spam-menu]')) setShowBulkMore(false);
      if (folderPickerRef.current && !folderPickerRef.current.contains(e.target)) {
        setShowFolderPicker(false);
      }
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, []);

  useEffect(() => {
    if (!showFolderPicker) setPickerSearch('');
  }, [showFolderPicker]);

  // Fixed-position the bulk-move picker against its toolbar button, clamped to
  // the viewport. The button sits near the panel's left edge, so a plain
  // right-aligned absolute popover clips against ancestor overflow once the
  // folder labels widen it; re-place on every size change (folders load async,
  // search filtering grows/shrinks the list).
  useLayoutEffect(() => {
    if (!showFolderPicker || isMobile) { setPickerPos(null); return; }
    const menu = pickerMenuRef.current;
    const anchor = folderPickerRef.current;
    if (!menu || !anchor) return;
    const place = () => {
      const a = anchor.getBoundingClientRect();
      const m = menu.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const x = Math.max(8, Math.min(a.right - m.width, vw - m.width - 8));
      const below = a.bottom + 4;
      const y = Math.max(8, below + m.height > vh ? a.top - m.height - 4 : below);
      setPickerPos(prev => (prev?.x === x && prev?.y === y ? prev : { x, y }));
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(menu);
    return () => observer.disconnect();
  }, [showFolderPicker, isMobile]);

  // Collapse any open thread when the message list resets
  useEffect(() => {
    setExpandedThreadId(null);
  }, [messagesRefreshToken]); // eslint-disable-line react-hooks/exhaustive-deps

  // Reset and load fresh when account/folder/filter changes
  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      // Don't attempt to load until we know which accounts exist.
      // Without this guard, the unified inbox query fires before getAccounts()
      // resolves, finds no account IDs, and returns empty — causing the blank
      // "All Inboxes" on first load.
      if (!accountsReady) return;
      listGenRef.current += 1;
      setLoadingMessages(true);
      setMessagesOffset(0);
      setHasMoreMessages(true);
      setCurrentPage(1);
      try {
        const params = { limit: pageSize, offset: 0 };
        scopeListParams(params, selectedAccountId, selectedFolder);
        applyListOrder(params, listOrder);
        if (unreadOnly) params.unreadOnly = 'true';
        if (threadedView) params.threaded = 'true';
        if (selectedFolder === 'INBOX' && (categorizationEnabled || selectedAccount?.categorization_enabled)) params.category = activeCategory;
        await refreshRequestRef.current.run(
          () => api.getMessages(params),
          (data) => {
            if (cancelled) return;
            setMessagesTotal(data.total);
            setMessages(applyReadGuard(data.messages));
            setMessagesOffset(data.messages.length);
            setHasMoreMessages(data.messages.length < data.total);

            // Pull the folder from IMAP whenever it is opened, not only when it happens to
            // be empty. Only INBOX is polled in the background, so every other folder showed
            // whatever backfill left behind: mail sent from another client, messages filed
            // from a phone, anything a server-side rule moved. Requiring the folder to be
            // empty meant it went stale permanently the moment it held one message.
            // A Sent, Drafts or Archive view across accounts (#856) pulls each account's folder
            // the list came from, each on its own interval, as if it were opened on its own.
            if (!selectedAccountId && isRoleView(selectedFolder)) {
              setRoleViewFolders(data.roleFolders ?? []);
              // The header counts are these folders' (folders[accountId]), and the sidebar loads
              // an account's folder list only when it is expanded: load the ones not loaded yet.
              const loaded = useStore.getState().folders;
              new Set((data.roleFolders ?? []).map(f => f.accountId)).forEach((accountId) => {
                if (!loaded[accountId]) api.getFolders(accountId).then(list => setFolders(accountId, list)).catch(() => {});
              });
            }
            const toSync = (selectedAccountId || !isRoleView(selectedFolder)
              ? [{ accountId: selectedAccountId, path: selectedFolder }]
              : data.roleFolders ?? []
            ).filter(({ accountId, path }) => shouldSyncFolder({
              accountId,
              folder: path,
              lastSyncedAt: folderSyncedAtRef.current.get(folderSyncKey(accountId, path)),
            }));
            if (toSync.length) {
              // Stamped before the request rather than after: the sync broadcasts
              // sync_complete, which becomes mailflow:refresh, which re-runs this effect.
              // Stamping late would let that second pass start another sync, and so on.
              for (const { accountId, path } of toSync) folderSyncedAtRef.current.set(folderSyncKey(accountId, path), Date.now());
              setFolderSyncing(true);
              Promise.allSettled(toSync.map(({ accountId, path }) => api.syncFolder(accountId, path)
                .catch(err => console.error('syncFolder failed:', err.message))))
                .finally(() => { if (!cancelled) setFolderSyncing(false); });
            } else {
              setFolderSyncing(false);
            }
          },
        );
      } catch (err) {
        console.error('Failed to load messages:', err);
        setFolderSyncing(false);
      } finally {
        if (!cancelled) setLoadingMessages(false);
      }
    };
    run();
    return () => { cancelled = true; };
  }, [selectedAccountId, selectedFolder, unreadOnly, activeCategory, pageSize, scrollMode, accountsReady, unifiedInboxAccountKey, messagesRefreshToken, threadedView, listOrder, categorizationEnabled, selectedAccount?.categorization_enabled, applyReadGuard, setHasMoreMessages, setLoadingMessages, setMessages, setMessagesOffset, setMessagesTotal, setRoleViewFolders, setFolders]);

  // Load next page (called by scroll or button)
  const loadMore = useCallback(async () => {
    if (loadingMessages || !hasMoreMessages) return;
    const gen = listGenRef.current;
    setLoadingMessages(true);
    try {
      // Read current offset directly from store to avoid stale closure
      const currentOffset = useStore.getState().messagesOffset;
      const params = { limit: pageSize, offset: currentOffset };
      scopeListParams(params, selectedAccountId, selectedFolder);
      applyListOrder(params, listOrder);
      if (unreadOnly) params.unreadOnly = 'true';
      if (useStore.getState().threadedView) params.threaded = 'true';
      if (selectedFolder === 'INBOX' && (categorizationEnabled || selectedAccount?.categorization_enabled)) params.category = activeCategory;
      const data = await api.getMessages(params);
      if (listGenRef.current !== gen) return;
      appendMessages(applyReadGuard(data.messages));
      setMessagesOffset(currentOffset + data.messages.length);
      setHasMoreMessages(currentOffset + data.messages.length < data.total);
    } catch (err) {
      console.error('Failed to load more messages:', err);
    } finally {
      // The new list's own load owns the flag once the list was replaced.
      if (listGenRef.current === gen) setLoadingMessages(false);
    }
  }, [selectedAccountId, selectedFolder, unreadOnly, activeCategory, pageSize, loadingMessages, hasMoreMessages, listOrder, categorizationEnabled, selectedAccount?.categorization_enabled, applyReadGuard, appendMessages, setHasMoreMessages, setLoadingMessages, setMessagesOffset]);

  // Listen for background refresh events from WebSocket. If a message was just
  // opened, give its body request a brief head start before reloading the full list.
  useEffect(() => {
    const run = async () => {
      try {
        const state = useStore.getState();
        const sm = state.scrollMode;
        const params = refreshListWindow({
          scrollMode: sm,
          currentPage: currentPageRef.current,
          pageSize: state.pageSize,
          loadedCount: state.messagesOffset,
        });
        scopeListParams(params, selectedAccountId, selectedFolder);
        applyListOrder(params, listOrder);
        if (unreadOnly) params.unreadOnly = 'true';
        if (state.threadedView) params.threaded = 'true';
        if (selectedFolder === 'INBOX' && (categorizationEnabled || selectedAccount?.categorization_enabled)) params.category = activeCategory;
        await refreshRequestRef.current.run(
          () => api.getMessages(params),
          (data) => {
            setMessagesTotal(data.total);
            // If the unread filter is on and the currently open message was just marked
            // read, the server won't return it — preserve it so the user can keep reading.
            let msgs = applyReadGuard(data.messages);
            const activeId = useStore.getState().selectedMessageId;
            if (unreadOnly && activeId && !msgs.some(m => m.id === activeId)) {
              const kept = useStore.getState().messages.find(m => m.id === activeId);
              if (kept) {
                const threaded = isThreadedList(state);
                const key = listRowKey(kept, threaded);
                const at = Math.max(0, msgs.findIndex(row => listRowKey(row, threaded) === key));
                msgs = uniqueListRows([...msgs.slice(0, at), kept, ...msgs.slice(at)], threaded);
              }
            }
            setMessages(msgs);
            if (sm === 'paginated') {
              setHasMoreMessages(false);
            } else {
              setMessagesOffset(data.messages.length);
              setHasMoreMessages(data.messages.length < data.total);
            }
          },
        );
      } catch { /* intentional */ }
    };

    const handler = () => {
      // Search results are their own list. The refresh is held, not dropped: clearing the search
      // hands it over (below), or the folder would come back as it was before the search.
      if (searchQuery.trim()) { trailingRefreshRef.current.request(true); return; }
      if (trailingRefreshRef.current.request(useStore.getState().loadingMessages)) {
        const delayMs = Math.max(0, recentMessageOpenUntilRef.current - Date.now());
        clearTimeout(deferredRefreshTimerRef.current);
        if (delayMs > 0) {
          deferredRefreshTimerRef.current = setTimeout(run, delayMs);
        } else {
          run();
        }
      }
    };
    window.addEventListener('mailflow:refresh', handler);
    return () => {
      window.removeEventListener('mailflow:refresh', handler);
      clearTimeout(deferredRefreshTimerRef.current);
    };
  }, [selectedAccountId, selectedFolder, unreadOnly, activeCategory, searchQuery, listOrder, categorizationEnabled, selectedAccount?.categorization_enabled, applyReadGuard, setHasMoreMessages, setMessages, setMessagesOffset, setMessagesTotal]);

  // Run the refresh held back while a load was in flight, once that load (and any append it
  // made) has finished.
  useEffect(() => {
    if (!loadingMessages && trailingRefreshRef.current.settle()) {
      window.dispatchEvent(new CustomEvent('mailflow:refresh'));
    }
  }, [loadingMessages]);

  // Search
  useEffect(() => {
    clearTimeout(searchTimer.current);
    if (!searchQuery.trim()) {
      searchSeq.current += 1;
      setIsSearching(false);
      setSearchResults([]);
      setSearchHasMore(false);
      setSearchError(null);
      searchFetchedOffsetRef.current = 0;
      // A refresh held while searching (new mail, a resume, another device's change) runs now.
      if (trailingRefreshRef.current.settle()) window.dispatchEvent(new CustomEvent('mailflow:refresh'));
      return;
    }
    setIsSearching(true);
    setSearchHasMore(false);
    setSearchError(null);
    const seq = ++searchSeq.current;
    searchTimer.current = setTimeout(async () => {
      try {
        const data = await api.search(searchQuery, selectedAccountId || undefined, { offset: 0, limit: searchPageSize, folder: searchFolder, unreadOnly });
        if (searchSeq.current !== seq) return;
        searchFetchedOffsetRef.current = data.messages.length;
        setSearchResults(applyReadGuard(data.messages));
        setSearchHasMore(data.messages.length === searchPageSize);
      } catch (err) {
        if (searchSeq.current === seq) {
          console.error('Search failed:', err);
          // Clear instead of leaving a previous query's results standing under
          // the new query text, and surface the failure (a swallowed rate-limit
          // 429 otherwise reads as "no results").
          setSearchResults([]);
          searchFetchedOffsetRef.current = 0;
          setSearchError(err.message || 'Search failed');
        }
      } finally {
        if (searchSeq.current === seq) setIsSearching(false);
      }
    }, 300);
    return () => clearTimeout(searchTimer.current);
  }, [searchQuery, selectedAccountId, searchFolder, searchPageSize, unreadOnly, searchReloadToken, unifiedInboxAccountKey, applyReadGuard, setIsSearching, setSearchResults]);

  // Re-run an active search (and refresh the folder view) after inbox rules run, since
  // rules can move messages out of the searched folder and a search snapshot would
  // otherwise keep showing them. Scoped to the explicit rules-ran event rather than the
  // frequent mailflow:refresh (which is intentionally ignored while searching to keep
  // results stable during background syncs). Fixes #223.
  useEffect(() => {
    const handler = () => {
      // Bumps the search effect if a query is active (it no-ops on an empty query);
      // the refresh event reloads the folder list when not searching.
      setSearchReloadToken(t => t + 1);
      window.dispatchEvent(new Event('mailflow:refresh'));
    };
    window.addEventListener('mailflow:rules-ran', handler);
    return () => window.removeEventListener('mailflow:rules-ran', handler);
  }, []);

  const loadMoreSearch = useCallback(async () => {
    if (searchLoadingMore) return;
    const qSnapshot = searchQuery; // capture before async gap
    const seq = searchSeq.current;
    setSearchLoadingMore(true);
    try {
      const offset = searchFetchedOffsetRef.current;
      const data = await api.search(qSnapshot, selectedAccountId || undefined, { offset, limit: searchPageSize, folder: searchFolder, unreadOnly });
      // Discard results if the query, account or folder changed while we were fetching
      if (searchSeq.current !== seq || useStore.getState().searchQuery !== qSnapshot) return;
      searchFetchedOffsetRef.current = offset + data.messages.length;
      const current = useStore.getState().searchResults;
      useStore.setState({ searchResults: [...current, ...applyReadGuard(data.messages)] });
      setSearchHasMore(data.messages.length === searchPageSize);
    } catch (err) {
      console.error('Search load more failed:', err);
    } finally {
      setSearchLoadingMore(false);
    }
  }, [searchQuery, selectedAccountId, searchFolder, searchPageSize, unreadOnly, searchLoadingMore, applyReadGuard]);

  const prefetchSearchAfterRemoval = useCallback(async (offset) => {
    const qSnapshot = useStore.getState().searchQuery;
    if (!qSnapshot.trim()) return;
    const seq = searchSeq.current;
    try {
      const data = await api.search(qSnapshot, selectedAccountId || undefined, { offset, limit: searchPageSize, folder: searchFolder, unreadOnly });
      if (searchSeq.current !== seq || useStore.getState().searchQuery !== qSnapshot) return;
      searchFetchedOffsetRef.current = Math.max(searchFetchedOffsetRef.current, offset + data.messages.length);
      const additions = applyReadGuard(data.messages);
      if (!additions.length) {
        setSearchHasMore(data.messages.length === searchPageSize);
        return;
      }
      useStore.setState(state => {
        const existing = new Set(state.searchResults.map(m => m.id));
        const missing = additions.filter(m => m && !existing.has(m.id));
        return missing.length ? { searchResults: [...state.searchResults, ...missing] } : {};
      });
      setSearchHasMore(data.messages.length === searchPageSize);
    } catch (err) {
      console.error('Search prefetch after delete failed:', err);
    }
  }, [selectedAccountId, searchFolder, searchPageSize, unreadOnly, applyReadGuard]);

  // Infinite scroll + scroll-to-top visibility
  const handleScroll = useCallback(() => {
    if (!listRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = listRef.current;
    setShowScrollTop(scrollTop > 400);
    setListScrolled(scrollTop > 2);
    if (scrollMode !== 'infinite' || loadingMessages || !hasMoreMessages) return;
    if (scrollTop + clientHeight >= scrollHeight - 300) {
      loadMore();
    }
  }, [scrollMode, loadMore, loadingMessages, hasMoreMessages]);

  // Load a specific page (paginated mode)
  const loadPage = useCallback(async (pageNum) => {
    if (loadingMessages) return;
    listGenRef.current += 1;
    setLoadingMessages(true);
    setCurrentPage(pageNum);
    try {
      const params = { limit: pageSize, offset: (pageNum - 1) * pageSize };
      scopeListParams(params, selectedAccountId, selectedFolder);
      applyListOrder(params, listOrder);
      if (unreadOnly) params.unreadOnly = 'true';
      if (threadedView) params.threaded = 'true';
      if (selectedFolder === 'INBOX' && (categorizationEnabled || selectedAccount?.categorization_enabled)) params.category = activeCategory;
      await refreshRequestRef.current.run(
        () => api.getMessages(params),
        (data) => {
          setMessagesTotal(data.total);
          setMessages(applyReadGuard(data.messages));
          setMessagesOffset((pageNum - 1) * pageSize + data.messages.length);
          setHasMoreMessages(false);
          setExpandedThreadId(null);
          if (listRef.current) listRef.current.scrollTop = 0;
        },
      );
    } catch (err) {
      console.error('Failed to load page:', err);
    } finally {
      setLoadingMessages(false);
    }
  }, [selectedAccountId, selectedFolder, unreadOnly, activeCategory, pageSize, loadingMessages, threadedView, listOrder, categorizationEnabled, selectedAccount?.categorization_enabled, applyReadGuard, setExpandedThreadId, setHasMoreMessages, setLoadingMessages, setMessages, setMessagesOffset, setMessagesTotal]);

  const handleSync = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      await api.syncNow(selectedAccountId || undefined);
      // syncNow only covers INBOX. Without this, pressing sync while looking at Sent or any
      // other folder appeared to do nothing to that folder at all, which is the more
      // surprising half of the same gap. Forced: the user asked, so the interval does not
      // apply.
      if (shouldSyncFolder({ accountId: selectedAccountId, folder: selectedFolder, force: true })) {
        folderSyncedAtRef.current.set(folderSyncKey(selectedAccountId, selectedFolder), Date.now());
        api.syncFolder(selectedAccountId, selectedFolder)
          .catch(err => console.error('syncFolder failed:', err.message));
      }
      // The server will send sync_complete via WebSocket when done, which triggers
      // mailflow:refresh (list reload) and mailflow:sync_done (spinner off). The sync runs after
      // the request answers, so without the socket (a phone back from the background, still
      // reconnecting) nothing said it was done: the list stayed as it was and the spinner ran
      // for 15 s. With no word from the socket the list is reloaded anyway, twice, since a sync
      // can take a while; the second time the spinner stops.
      const startedAt = Date.now();
      MANUAL_SYNC_FALLBACK_MS.forEach((delay, i) => setTimeout(() => {
        if (lastSyncDoneAtRef.current < startedAt) window.dispatchEvent(new CustomEvent('mailflow:refresh'));
        if (i === MANUAL_SYNC_FALLBACK_MS.length - 1) setSyncing(false);
      }, delay));
    } catch (err) {
      console.error('Sync failed:', err);
      setSyncing(false);
    }
  };
  // Always keep ref current so touch handlers never go stale
  handleSyncRef.current = handleSync;

  // Pull-to-refresh touch listeners (mobile only)
  useEffect(() => {
    if (!isMobile) return;
    const el = listRef.current;
    if (!el) return;
    const THRESHOLD = 64;
    const MAX_PULL = 80;

    const onTouchStart = (e) => {
      if (el.scrollTop !== 0) return;
      pullStartXRef.current = e.touches[0].clientX;
      pullStartYRef.current = e.touches[0].clientY;
      pullDirectionRef.current = null;
    };

    const onTouchMove = (e) => {
      if (pullStartYRef.current === null) return;
      const dx = e.touches[0].clientX - pullStartXRef.current;
      const delta = e.touches[0].clientY - pullStartYRef.current;
      if (!pullDirectionRef.current) {
        if (Math.abs(dx) < 6 && Math.abs(delta) < 6) return;
        pullDirectionRef.current = Math.abs(dx) > Math.abs(delta) ? 'h' : 'v';
      }
      if (pullDirectionRef.current === 'h') return;
      if (delta > 0 && el.scrollTop === 0) {
        e.preventDefault();
        const d = Math.min(delta * 0.5, MAX_PULL);
        pullDistRef.current = d;
        setPullDistance(d);
      } else if (el.scrollTop > 0) {
        pullStartYRef.current = null;
        pullDistRef.current = 0;
        setPullDistance(0);
      }
    };

    const resetPull = () => {
      pullStartXRef.current = null;
      pullStartYRef.current = null;
      pullDirectionRef.current = null;
      pullDistRef.current = 0;
      setPullDistance(0);
    };

    const onTouchEnd = () => {
      if (pullStartYRef.current === null) return;
      const dist = pullDistRef.current;
      resetPull();
      if (dist >= THRESHOLD) handleSyncRef.current?.();
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', resetPull, { passive: true });
    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', resetPull);
    };
  }, [isMobile]);

  // Animate the sync icon on WS sync_complete — the actual list refresh is handled
  // by the mailflow:refresh listener above (also fired on sync_complete), so this
  // handler only needs to toggle the spinner. Having both handlers re-fetch the list
  // caused two concurrent setMessages() calls racing each other.
  useEffect(() => {
    const handler = async () => {
      lastSyncDoneAtRef.current = Date.now();
      setSyncing(true);
      setTimeout(() => setSyncing(false), 1200);
    };
    window.addEventListener('mailflow:sync_done', handler);
    return () => window.removeEventListener('mailflow:sync_done', handler);
  }, []);

  const listThreaded = isThreadedList({ threadedView, selectedFolder }, { search: !!searchQuery.trim() });
  const isThreadListRow = useCallback((message) => {
    const messageCount = Number.parseInt(message.message_count, 10);
    return listThreaded && message.thread_id && messageCount > 1;
  }, [listThreaded]);

  // Resolves the sub-messages a thread-wide action applies to. Defaults to the server rather
  // than the expansion-time cache: a thread gains messages while you look at it, and acting on
  // the snapshot left newer ones unread (unreachable, since the row then rendered as read) or,
  // on the delete and move paths, silently untouched. See utils/threadActions.js.
  // The thread holds every enabled account's copies, but outside the unified inbox the row
  // stands for its own account's only, so that is all the action takes.
  const resolveMessagesForThreadAction = useCallback(async (message, { allowCache = false } = {}) => {
    const tid = message.thread_id || message.id;
    const effectiveFolder = selectedAccountId ? selectedFolder : 'INBOX';
    return resolveThreadMessages({
      message,
      isThreadRow: isThreadListRow(message),
      cached: threadMessages[tid],
      allowCache,
      fetchThread: () => api.getThread(tid, effectiveFolder, isUnified),
      accountId: isUnified ? null : message.account_id,
    });
  }, [isThreadListRow, threadMessages, selectedAccountId, selectedFolder, isUnified]);

  const invalidateThreadCache = useCallback((threadId) => {
    invalidateThreadLoad(threadLoadVersionsRef.current, threadId);
    clearThreadMessages(threadId);
    if (useStore.getState().loadingThread === threadId) setLoadingThread(null);
  }, [clearThreadMessages, setLoadingThread]);

  // In one account's view an expanded conversation also lists another account's copies (#476),
  // which the action left alone; a unified-inbox row stands for every copy.
  const setCachedThreadRead = useCallback((message, read) => {
    const tid = message.thread_id || message.id;
    if (threadMessages[tid]) {
      setThreadMessages(tid, threadMessages[tid].map(msg => (
        isUnified || msg.account_id === message.account_id ? { ...msg, is_read: read } : msg
      )));
    }
  }, [threadMessages, setThreadMessages, isUnified]);

  const setCachedThreadStarred = useCallback((message, starred) => {
    const tid = message.thread_id || message.id;
    if (threadMessages[tid]) {
      setThreadMessages(tid, threadMessages[tid].map(msg => (
        isUnified || msg.account_id === message.account_id ? { ...msg, is_starred: starred } : msg
      )));
    }
  }, [threadMessages, setThreadMessages, isUnified]);

  const setMessagesReadState = useCallback(async (message, read) => {
    // An explicit read or unread wins over a delayed automatic read still pending for the row.
    cancelScheduledMarkReadFor(message.id);
    const isThreadRow = isThreadListRow(message);
    const unreadCount = Number.parseInt(message.unread_count, 10);
    // Use the row's own unread_count as the immediate estimate.
    // For thread rows this is the aggregate already present on the row;
    // for single messages it is always 1 (or 0 if already in the target state).
    const estimatedDelta = isThreadRow && Number.isFinite(unreadCount) ? unreadCount : 1;

    // Immediate optimistic update — do not wait for thread resolution.
    // For unexpanded thread rows this avoids a visible delay caused by the
    // api.getThread call inside resolveMessagesForThreadAction.
    if (isThreadRow) {
      updateMessage(message.id, { is_read: read, unread_count: read ? 0 : estimatedDelta });
      // setCachedThreadRead intentionally deferred until after resolution so
      // that actionMessages still reflects the pre-update sub-message states,
      // letting us compute the exact delta for any needed correction.
    } else {
      updateMessage(message.id, { is_read: read, unread_count: read ? 0 : 1 });
    }
    if (read) {
      if (estimatedDelta > 0) {
        decrementUnread(message.account_id, estimatedDelta);
        adjustCategoryCount(message.category, -estimatedDelta);
      }
    } else {
      if (estimatedDelta > 0) {
        incrementUnread(message.account_id, estimatedDelta);
        adjustCategoryCount(message.category, estimatedDelta);
      }
    }

    // Resolve the individual sub-messages needed for the bulk API call.
    // For unexpanded thread rows this fires api.getThread, but the UI has
    // already updated above so the user sees no delay.
    let actionMessages;
    try {
      actionMessages = await resolveMessagesForThreadAction(message);
    } catch (err) {
      console.error('Failed to load thread for read state change:', err.message);
      // Revert the optimistic update
      if (isThreadRow) {
        updateMessage(message.id, { is_read: !read, unread_count: !read ? 0 : estimatedDelta });
      } else {
        updateMessage(message.id, { is_read: !read, unread_count: !read ? 0 : 1 });
      }
      if (read && estimatedDelta > 0) { incrementUnread(message.account_id, estimatedDelta); adjustCategoryCount(message.category, estimatedDelta); }
      else if (!read && estimatedDelta > 0) { decrementUnread(message.account_id, estimatedDelta); adjustCategoryCount(message.category, -estimatedDelta); }
      return;
    }

    actionMessages.forEach(msg => cancelScheduledMarkReadFor(msg.id));

    // Compute exact delta from sub-message states (before mutating the cache).
    const actualDelta = read
      ? actionMessages.filter(msg => !msg.is_read).length
      : actionMessages.filter(msg => msg.is_read).length;
    // And its split by account. With conversations on, a thread row can hold another
    // account's copy of the same email (#476); that copy's unread belongs to THAT account's
    // badge, while the estimate above had to charge the whole row to the row's own account.
    const actualByAccount = unreadDeltaByAccount(actionMessages, read, message.account_id);

    // Now update the thread cache and correct the parent row if our estimate was off.
    if (isThreadRow) {
      setCachedThreadRead(message, read);
      if (actualDelta !== estimatedDelta) {
        updateMessage(message.id, { is_read: read, unread_count: read ? 0 : actionMessages.length });
      }
    }

    // Correct the sidebar badges per account: each account's actual change, minus what the
    // estimate already charged to it (all of it went to the row's own account, none elsewhere).
    for (const accountId of new Set([message.account_id, ...actualByAccount.keys()])) {
      const diff = (actualByAccount.get(accountId) || 0) - (accountId === message.account_id ? estimatedDelta : 0);
      if (diff === 0) continue;
      if (read) {
        if (diff > 0) decrementUnread(accountId, diff);
        else incrementUnread(accountId, -diff);
      } else {
        if (diff > 0) incrementUnread(accountId, diff);
        else decrementUnread(accountId, -diff);
      }
    }
    // Category counts are not per account, so the total delta still applies.
    if (actualDelta !== estimatedDelta) {
      const diff = actualDelta - estimatedDelta;
      adjustCategoryCount(message.category, read ? -diff : diff);
    }

    let tokens = [];
    if (read) {
      tokens = actionMessages.map(msg => setPending(msg.id, msg.account_id));
    } else {
      actionMessages.forEach(msg => clearReadGuard(msg.id));
    }

    try {
      await api.bulkRead(actionMessages.map(msg => msg.id), read);
      if (read) actionMessages.forEach((msg, i) => settleMarkRead(msg.id, msg.account_id, tokens[i]));
    } catch (err) {
      console.error('markRead failed:', err);
      // A read the user has since undone by hand is theirs now: nothing to roll back.
      if (read && !actionMessages.map((msg, i) => failMarkRead(msg.id, tokens[i])).some(Boolean)) return;
      if (isThreadRow) {
        updateMessage(message.id, { is_read: !read, unread_count: read ? actualDelta : 0 });
        setCachedThreadRead(message, !read);
      } else {
        updateMessage(message.id, { is_read: !read, unread_count: read ? 1 : 0 });
      }
      // Give each account back exactly what it was charged.
      for (const [accountId, n] of actualByAccount) {
        if (read) incrementUnread(accountId, n); else decrementUnread(accountId, n);
      }
      if (actualDelta > 0) adjustCategoryCount(message.category, read ? actualDelta : -actualDelta);
    }
  }, [
    resolveMessagesForThreadAction, isThreadListRow, updateMessage, setCachedThreadRead,
    decrementUnread, incrementUnread, adjustCategoryCount,
  ]);

  const handleMarkRead = (e, message) => {
    e.stopPropagation();
    setMessagesReadState(message, !message.is_read);
  };

  const setMessagesStarredState = useCallback(async (message, starred) => {
    let actionMessages;
    try {
      actionMessages = await resolveMessagesForThreadAction(message);
    } catch (err) {
      console.error('Failed to load thread for star state change:', err.message);
      return;
    }

    const isThreadRow = isThreadListRow(message);
    // The action takes every message of a conversation, so unstarring leaves none of the others
    // starred either (#903). A failure puts the row back as it was.
    const before = { is_starred: Boolean(message.is_starred), others_starred: Boolean(message.others_starred) };
    updateMessage(message.id, isThreadRow && !starred ? { is_starred: false, others_starred: false } : { is_starred: starred });
    if (isThreadRow) setCachedThreadStarred(message, starred);

    try {
      await Promise.all(actionMessages.map(msg => api.markStarred(msg.id, starred)));
    } catch (err) {
      console.error('markStarred failed:', err.message);
      updateMessage(message.id, isThreadRow ? before : { is_starred: before.is_starred });
      if (isThreadRow) setCachedThreadStarred(message, !starred);
    }
  }, [resolveMessagesForThreadAction, isThreadListRow, updateMessage, setCachedThreadStarred]);

  // A conversation row is starred when any of its messages is (isStarredRow): its star unstars
  // the lot, as the filled star it shows says it will (#903).
  const handleStar = (e, message) => {
    e.stopPropagation();
    setMessagesStarredState(message, !isStarredRow(message));
  };

  // The star of one message in an expanded conversation: that message alone, as the reading
  // pane's star does. The store works out from it whether the row is still starred.
  const handleStarThreadMessage = useCallback(async (e, msg) => {
    e.stopPropagation();
    const starred = !msg.is_starred;
    updateMessage(msg.id, { is_starred: starred });
    try {
      await api.markStarred(msg.id, starred);
    } catch (err) {
      console.error('markStarred failed:', err.message);
      updateMessage(msg.id, { is_starred: !starred });
    }
  }, [updateMessage]);

  // Undo-able delete: optimistically remove, delay the API call by 4.5s so user can undo
  const scheduleDelete = useCallback(async (message) => {
    const tid = message.thread_id || message.id;
    const isThreadRow = isThreadListRow(message);
    const key = isThreadRow ? `thread:${tid}` : message.id;
    if (pendingDeleteTimers.current.has(key)) return;

    let deleteMessages = [message];
    try {
      // Drafts and the rest of a conversation are never deleted together (keepDraftsApart).
      deleteMessages = keepDraftsApart(await resolveMessagesForThreadAction(message), message.id);
    } catch (err) {
      console.error('Failed to load thread for delete:', err.message);
      addNotification({ type: 'error', title: t('messageList.deleted.failTitle'), body: t('messageList.deleted.failBody') });
      return;
    }

    const ids = [...new Set(deleteMessages.map(msg => msg.id).filter(Boolean))];
    const visibleMessage = message;
    ids.forEach((id) => setPendingDelete(id));

    // Open what takes its place (the afterRemove setting) before removing this one.
    advanceSelectionAfterRemoval(visibleMessage.id);

    removeMessage(visibleMessage.id);
    if (expandedThreadId === tid) setExpandedThreadId(null);

    const unreadCount = Number.parseInt(message.unread_count, 10);
    const unreadDelta = Number.isFinite(unreadCount)
      ? unreadCount
      : deleteMessages.filter(msg => !msg.is_read).length;
    if (unreadDelta > 0) decrementUnread(message.account_id, unreadDelta, { undoable: true });

    const timer = setTimeout(async () => {
      pendingDeleteTimers.current.delete(key);
      try {
        if (ids.length > 1) {
          const result = await api.bulkDelete(ids);
          const deletedSet = new Set(result.deleted ?? []);
          ids.forEach(id => (deletedSet.has(id) ? setCompletedDelete(id) : clearDeleteGuard(id)));
          const failedIds = ids.filter(id => !deletedSet.has(id));
          if (failedIds.length > 0) {
            const idToMsg = new Map(deleteMessages.map(m => [m.id, m]));
            const failedUnreadDelta = failedIds.filter(id => idToMsg.has(id) && !idToMsg.get(id).is_read).length;
            useStore.getState().restoreMessages([visibleMessage]);
            if (failedUnreadDelta > 0) incrementUnread(message.account_id, failedUnreadDelta);
            addNotification({
              type: 'error',
              title: t('messageList.bulkDeleted.failTitle'),
              body: t('messageList.bulkDeleted.failBody', { count: failedIds.length }),
            });
          }
        } else {
          await api.deleteMessage(ids[0] || visibleMessage.id);
          ids.forEach((id) => setCompletedDelete(id));
        }
      } catch {
        ids.forEach((id) => clearDeleteGuard(id));
        useStore.getState().restoreMessages([visibleMessage]);
        if (unreadDelta > 0) incrementUnread(message.account_id, unreadDelta);
        addNotification({
          type: 'error',
          title: ids.length > 1 ? t('messageList.bulkDeleted.failTitle') : t('messageList.deleted.failTitle'),
          body: ids.length > 1 ? t('messageList.bulkDeleted.failBody', { count: ids.length }) : t('messageList.deleted.failBody'),
        });
      }
    }, UNDO_COMMIT_DELAY_MS);
    pendingDeleteTimers.current.set(key, { timer, message: visibleMessage, ids });
    addNotification({
      title: ids.length > 1 ? t('messageList.bulkDeleted.title', { count: ids.length }) : t('messageList.deleted.title'),
      body: ids.length > 1 ? t('messageList.bulkDeleted.body') : t('messageList.deleted.body'),
      onUndo: () => {
        const pending = pendingDeleteTimers.current.get(key);
        if (!pending) return;
        clearTimeout(pending.timer);
        pendingDeleteTimers.current.delete(key);
        ids.forEach((id) => clearPendingDelete(id));
        useStore.getState().restoreMessages([visibleMessage]);
        if (unreadDelta > 0) incrementUnread(message.account_id, unreadDelta);
      },
    });
  }, [
    isThreadListRow, expandedThreadId, resolveMessagesForThreadAction,
    removeMessage, setExpandedThreadId, decrementUnread, incrementUnread,
    addNotification, t,
  ]);

  // Antispam helpers (v0.1).
  //
  // Strategy for both mark-as-spam and mark-as-ham:
  //   1. Optimistically remove the message(s) from the visible list and decrement
  //      unread counts — same pattern as scheduleDelete above.
  //   2. Show a toast with Undo (4.5s window). Undo restores the message locally
  //      and cancels the API call via a per-message timer.
  //   3. After the timer fires, call api.markSpam / api.markHam per id in parallel
  //      (Promise.allSettled). On any failure, restore the messages that failed
  //      and show an error toast.
  //
  // Bulk is handled by collecting `messages` from selectedIds if multiple are
  // selected; the caller (handleContextAction) decides which set to pass.

  const performSpamLabel = useCallback(async (messages, label) => {
    if (!messages.length) return;
    const ids = messages.map(m => m.id);
    const isBulk = ids.length > 1;

    // Optimistic local update: remove from view + drop unread badges. A selection in All Inboxes
    // can span accounts, so each account's badge moves by its own unread messages.
    const unread = unreadCountsByAccount(messages);
    const accountIds = [...new Set(messages.map(m => m.account_id))];
    const hold = holdRemoval(messages);
    removeMessages(ids);
    unread.forEach((n, acct) => decrementUnread(acct, n, { undoable: true }));

    // Sidebar folder badges are not adjusted here. They render the counts the IMAP server
    // reported for each folder, so a local guess would be overwritten by the next observation
    // and could not be reconciled against it. The account badge above keeps its bounded
    // optimistic window; folder badges follow the status poll.

    // Per-id timer map so Undo can cancel any pending API call.
    const timers = new Map();
    let settled = false;
    const undo = () => {
      // Already sent (a flush, as the page went into the back-forward cache): nothing to undo.
      if (!releaseUndoable(timers.get('__call__'))) return;
      settled = true;
      timers.forEach(timer => releaseUndoable(timer));
      timers.clear();
      hold.release();
      // Restore the messages in their original position (re-sort by date).
      useStore.getState().restoreMessages(messages);
      unread.forEach((n, acct) => incrementUnread(acct, n));
    };

    const performCall = (id) => {
      const fn = label === 'spam' ? api.markSpam : api.markHam;
      return fn(id).catch(err => ({ __failed: true, id, message: err.message }));
    };

    timers.set('__call__', holdUndoable(async () => {
      if (settled) return;
      timers.delete('__call__');
      const results = await Promise.allSettled(ids.map(performCall));
      const failed = [];
      results.forEach((r, i) => {
        if (r.status === 'rejected' || r.value?.__failed) failed.push(ids[i]);
      });
      hold.settle(ids.filter(id => !failed.includes(id)));
      if (failed.length) {
        const failedMsgs = messages.filter(m => failed.includes(m.id));
        useStore.getState().restoreMessages(failedMsgs);
        unreadCountsByAccount(failedMsgs).forEach((n, acct) => incrementUnread(acct, n));
        const titleKey = label === 'spam' ? 'spam.failTitle' : 'spam.failHamTitle';
        const bodyKey = label === 'spam' ? 'spam.failBody' : 'spam.failHamBody';
        addNotification({
          type: 'error',
          title: t(titleKey),
          body: isBulk ? t('spam.failBodyBulk', { count: failed.length }) : t(bodyKey),
        });
      }
      // Safety net: after the IMAP move actually completes (or partially
      // fails), reconcile sidebar counts and folder badges with the server.
      // Even if our optimistic math was right, edge cases like the user
      // moving messages between two folders that share a parent, or a
      // concurrent IMAP IDLE update, can desync the local counters.
      api.getUnreadCounts().then(c => useStore.getState().setUnreadCounts(c)).catch(() => {});
      accountIds.forEach(acct => {
        api.getFolders(acct).then(f => useStore.getState().setFolders(acct, f)).catch(() => {});
      });
    }, UNDO_COMMIT_DELAY_MS));

    addNotification({
      title: label === 'spam'
        ? (isBulk ? t('spam.movedToSpamBulk', { count: ids.length }) : t('spam.movedToSpam'))
        : (isBulk ? t('spam.movedToInboxBulk', { count: ids.length }) : t('spam.movedToInbox')),
      body: messages[0].subject || t('common.noSubject'),
      onUndo: undo,
    });
  }, [removeMessages, decrementUnread, incrementUnread, addNotification, t]);

  // On page unload (refresh/close), fire pending deletes with keepalive:true so the
  // browser completes the request even after the page tears down. Clears the map so
  // the unmount cleanup below does not double-fire on normal navigation.
  useEffect(() => {
    const handleBeforeUnload = () => {
      pendingDeleteTimers.current.forEach(({ timer, message, ids }) => {
        clearTimeout(timer);
        const deleteIds = ids?.length ? ids : [message.id];
        try {
          if (deleteIds.length > 1) {
            fetch('/api/mail/messages/bulk-delete', {
              method: 'POST',
              credentials: 'include',
              headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MailFlow' },
              body: JSON.stringify({ ids: deleteIds }),
              keepalive: true,
            });
          } else {
            fetch(`/api/mail/messages/${deleteIds[0]}`, {
              method: 'DELETE',
              credentials: 'include',
              headers: { 'X-Requested-With': 'MailFlow' },
              keepalive: true,
            });
          }
        } catch { /* keepalive not supported — best effort */ }
      });
      pendingDeleteTimers.current.clear();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, []);

  // On normal unmount (navigating away), immediately fire any pending deletes.
  // Navigating away during the 4.5s undo window should still delete the message —
  // cancelling the timer would silently leave it on the server.
  // (Page refresh is handled by the beforeunload listener above which clears the map first.)
  // Locking fires them too, before the lock reaches the server: the unmount that follows the
  // lock would send them after it, and they would be refused.
  useEffect(() => {
    const flushDeletes = () => {
      pendingDeleteTimers.current.forEach(({ timer, message, ids }) => {
        clearTimeout(timer);
        const deleteIds = ids?.length ? ids : [message.id];
        const deletePromise =
          deleteIds.length > 1
            ? api.bulkDelete(deleteIds)
            : api.deleteMessage(deleteIds[0]);
        deletePromise
          .then(result => {
            const actuallyDeleted = new Set(result?.deleted ?? deleteIds);
            deleteIds.forEach(id => (actuallyDeleted.has(id) ? setCompletedDelete(id) : clearDeleteGuard(id)));
          })
          .catch(() => { deleteIds.forEach((id) => clearDeleteGuard(id)); });
      });
      pendingDeleteTimers.current.clear();
    };
    window.addEventListener('mailflow:will-lock', flushDeletes);
    return () => {
      window.removeEventListener('mailflow:will-lock', flushDeletes);
      flushDeletes();
    };
  }, []);

  const handleDelete = (e, message) => {
    e.stopPropagation();
    scheduleDelete(message);
  };

  // Mobile swipe action handlers (no event object needed)
  const handleSwipeDelete = useCallback((message) => {
    scheduleDelete(message);
  }, [scheduleDelete]);

  const handleSwipeToggleRead = useCallback(async (message) => {
    const unreadCount = Number.parseInt(message.unread_count, 10);
    const hasThreadUnreadCount = Number.isFinite(unreadCount);
    const isUnread = hasThreadUnreadCount ? unreadCount > 0 : !message.is_read;
    await setMessagesReadState(message, isUnread);
  }, [setMessagesReadState]);

  const handleSwipeArchive = useCallback(async (message) => {
    const archiveMessage = archiveVisibleMessageRef.current;
    if (!archiveMessage) return;
    const threadRow = isThreadListRow(message);
    const threadId = message.thread_id || message.id;
    const threadGuard = threadRow ? threadGuardKey(threadId, message) : null;
    const guards = [message.id, threadGuard].filter(Boolean);
    const viewKey = archiveViewKeyRef.current;

    refreshRequestRef.current.invalidate();
    guards.forEach(setPendingDelete);
    advanceSelectionAfterRemoval(message.id);
    removeMessage(message.id);
    if (threadRow && expandedThreadId === threadId) setExpandedThreadId(null);
    const aggregateUnread = Number.parseInt(message.unread_count, 10);
    const optimisticUnread = threadRow && Number.isFinite(aggregateUnread)
      ? aggregateUnread
      : (message.is_read ? 0 : 1);
    if (optimisticUnread > 0) decrementUnread(message.account_id, optimisticUnread, { undoable: true });
    // The conversation read now as well, for a flush that cannot wait to read it (see flushUndoables).
    const early = threadRow ? resolveMessagesForThreadAction(message).catch(() => null) : null;
    const archiveAction = createUndoableCommit({
      delayMs: UNDO_COMMIT_DELAY_MS,
      commit: async ({ flushing = false } = {}) => {
        guards.forEach(clearDeleteGuard);
        await archiveMessage(message, { alreadyRemoved: true, viewKey, ...(flushing ? { resolved: early } : {}) });
      },
      undo: () => {
        guards.forEach(clearDeleteGuard);
        restoreMessagesIfViewCurrent(viewKey, archiveViewKeyRef, [message]);
        if (optimisticUnread > 0) incrementUnread(message.account_id, optimisticUnread);
      },
    });
    addNotification({
      title: t('messageList.bulkArchived.title', { count: 1 }),
      body: message.subject || '',
      onUndo: archiveAction.undo,
    });
  }, [
    isThreadListRow, threadGuardKey, expandedThreadId,
    removeMessage, setExpandedThreadId, decrementUnread, incrementUnread,
    addNotification, t, resolveMessagesForThreadAction,
  ]);

  const handleSwipeStar = useCallback((message) => {
    setMessagesStarredState(message, !isStarredRow(message));
  }, [setMessagesStarredState]);

  const handleSwipeReply = useCallback((message, replyAll = false) => {
    const myAccount = accounts.find(a => a.id === message.account_id);
    const { to: sender, allRecipients } = resolveReplyRecipients(message, myAccount, useStore.getState().folders);
    const replyAliasId = pickMessageReplyAlias(message, myAccount);

    const referencesChain = [message.in_reply_to, message.message_id]
      .filter(Boolean).join(' ').trim() || null;
    const rawSubject = (message.subject || '').trim();

    openCompose({
      to: sender,
      cc: replyAll ? allRecipients : [],
      subject: rawSubject.startsWith('Re:') ? rawSubject : rawSubject ? `Re: ${rawSubject}` : 'Re:',
      body: '',
      quotedBody: '',
      inReplyTo: message.message_id,
      references: referencesChain,
      accountId: message.account_id,
      aliasId: replyAliasId,
      isReply: true,
      isReplyAll: replyAll,
      originalFrom: sender,
      allRecipients,
      threadId: message.thread_id,
    });
  }, [accounts, openCompose]);
  
  const runSwipeAction = useCallback((action, message) => {
    switch (action) {
      case 'archive':
        handleSwipeArchive(message);
        break;
      case 'delete':
        handleSwipeDelete(message);
        break;
      case 'star':
        handleSwipeStar(message);
        break;
      case 'markRead':
        handleSwipeToggleRead(message);
        break;
      case 'reply':
        handleSwipeReply(message, false);
        break;
      case 'replyAll':
        handleSwipeReply(message, true);
        break;
      case 'snooze':
        // The row's Snooze picker, as its menu opens it (#840): a time chosen snoozes the row,
        // dismissing it leaves the row where it was. On a phone the menu places itself.
        setContextMenu({ x: window.innerWidth / 2, y: window.innerHeight / 2, message, defaultSnoozeView: true });
        break;
      default:
        break;
    }
  }, [handleSwipeArchive, handleSwipeDelete, handleSwipeReply, handleSwipeStar, handleSwipeToggleRead]);

  // ── Bulk selection helpers ───────────────────────────────────
  const toggleSelect = useCallback((id) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }, []);

  const selectAll = useCallback((msgs) => {
    setSelectedIds(new Set(msgs.map(m => m.id)));
    setSelectionModeActive(true);
  }, []);

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
    setSelectionModeActive(false);
    setShowFolderPicker(false);
    setShowBulkMore(false);
    lastSelectIdxRef.current = -1;
  }, []);

  useEffect(() => {
    clearSelection();
  }, [showContacts, showAdmin, composing, mobileSidebarOpen, mobileSearchOpen, selectedMessageId,
    selectedAccountId, selectedFolder, searchQuery, activeCategory, unreadOnly, listOrderKey, currentPage, clearSelection]);

  // Derived from store — must be declared before callbacks that use it in dependency arrays
  const displayMessages = useMemo(
    () => uniqueListRows(searchQuery.trim() ? searchResults : messages, listThreaded),
    [searchQuery, searchResults, messages, listThreaded],
  );

  // Folder search results — shown at the top when searching with a plain query
  // (no special operator prefixes like from:, to:, subject:, has:, is:)
  const folderSearchResults = (() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    if (/(?:^|\s)-?(?:from|to|subject|has|is|cc|bcc|in|after|before):/.test(q)) return [];
    const results = [];
    for (const [accountId, folderList] of Object.entries(folders)) {
      if (!Array.isArray(folderList)) continue;
      const account = accounts.find(a => a.id === accountId);
      for (const folder of folderList) {
        const name = (folder.name || folder.path || '').toLowerCase();
        const path = (folder.path || '').toLowerCase();
        if (name.includes(q) || path.includes(q)) {
          results.push({ ...folder, accountId, accountName: account?.name || account?.email_address || '' });
        }
      }
    }
    return results;
  })();
  // Keep scRef in sync so scheduleDelete can read displayMessages without a stale closure
  scRef.current.displayMessages = displayMessages;
  // Same reason for the drag source: dragstart is synchronous and handleRowDragStart is
  // registered once ([] deps), so it reads the thread predicate and the fetch context from
  // here rather than closing over values that would be stale the moment the folder changes.
  scRef.current.isThreadListRow = isThreadListRow;
  scRef.current.threadFetchFolder = selectedAccountId ? selectedFolder : 'INBOX';
  scRef.current.threadFetchUnified = isUnified;

  const handleListKeyDown = useCallback((event) => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    if (event.target.matches('button[data-message-open]')) {
      const rows = [...event.currentTarget.querySelectorAll('button[data-message-open]:not(:disabled):not([tabindex="-1"])')];
      const next = rows[rows.indexOf(event.target) + step];
      next?.focus();
    } else {
      shortcutBus.emit(step > 0 ? 'nextMessage' : 'prevMessage');
    }
  }, []);

  // Called when the avatar is clicked: enters selection mode and selects that message
  const handleAvatarClick = useCallback((id) => {
    const idx = displayMessages.findIndex(m => m.id === id);
    lastSelectIdxRef.current = idx;
    setSelectionModeActive(true);
    setSelectedIds(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }, [displayMessages]);

  // Called for normal (non-shift) row checkbox toggles — tracks anchor for range select
  const handleRowToggleSelect = useCallback((id) => {
    const idx = displayMessages.findIndex(m => m.id === id);
    lastSelectIdxRef.current = idx;
    setSelectedIds(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }, [displayMessages]);

  // #220: Ctrl/Cmd- or Shift-click on a row OUTSIDE selection mode enters it in one action,
  // the way desktop file managers do. The message already open in the pane is the anchor
  // when there is one: Ctrl/Cmd seeds {anchor, clicked}; Shift seeds the whole range between
  // them. Without an anchor, the clicked row alone starts the selection.
  const handleModifierSelect = useCallback((id, isRange) => {
    const msgs = displayMessages;
    const clickedIdx = msgs.findIndex(m => m.id === id);
    if (clickedIdx === -1) return;
    const anchorIdx = msgs.findIndex(m => m.id === selectedMessageId);
    setSelectionModeActive(true);
    setSelectedIds(() => {
      const next = new Set();
      if (isRange && anchorIdx >= 0) {
        for (let i = Math.min(anchorIdx, clickedIdx); i <= Math.max(anchorIdx, clickedIdx); i++) {
          next.add(msgs[i].id);
        }
      } else {
        if (anchorIdx >= 0) next.add(msgs[anchorIdx].id);
        next.add(id);
      }
      return next;
    });
    lastSelectIdxRef.current = clickedIdx;
  }, [displayMessages, selectedMessageId]);

  // Called on shift-click: selects all rows between anchor and current index
  const handleRangeSelect = useCallback((id) => {
    const msgs = displayMessages;
    const clickedIdx = msgs.findIndex(m => m.id === id);
    if (clickedIdx === -1) return;
    const anchor = lastSelectIdxRef.current >= 0 ? lastSelectIdxRef.current : clickedIdx;
    const lo = Math.min(anchor, clickedIdx);
    const hi = Math.max(anchor, clickedIdx);
    setSelectedIds(prev => {
      const next = new Set(prev);
      for (let i = lo; i <= hi; i++) next.add(msgs[i].id);
      return next;
    });
    lastSelectIdxRef.current = clickedIdx;
  }, [displayMessages]);

  const handleBulkDelete = useCallback(async (ids, msgs) => {
    const key = `bulk:${ids[0]}`;
    // Selected thread rows delete the whole conversation, matching the
    // single-row delete path — without this only each thread's visible
    // (newest) message was deleted and the rest of the thread survived.
    let deleteIds = ids;
    try {
      const resolved = await Promise.all(msgs.map(async m => keepDraftsApart(await resolveMessagesForThreadAction(m), m.id)));
      deleteIds = [...new Set([...ids, ...resolved.flat().map(m => m?.id).filter(Boolean)])];
    } catch (err) {
      console.error('Failed to load thread for bulk delete:', err.message);
    }
    const searchOffsetBeforeRemoval = searchFetchedOffsetRef.current;
    const shouldPrefetchSearch = Boolean(useStore.getState().searchQuery.trim() && searchHasMore);
    deleteIds.forEach(id => setPendingDelete(id));
    removeMessages(ids);
    if (shouldPrefetchSearch) {
      prefetchSearchAfterRemoval(searchOffsetBeforeRemoval);
    }
    const rowUnread = msg => parseInt(msg.unread_count) || (msg.is_read ? 0 : 1);
    const unread = unreadCountsByAccount(msgs, rowUnread);
    unread.forEach((count, accountId) => decrementUnread(accountId, count, { undoable: true }));
    setSelectedIds(new Set());
    setSelectionModeActive(false);
    setShowFolderPicker(false);
    let undone = false;
    const timer = setTimeout(async () => {
      pendingDeleteTimers.current.delete(key);
      if (undone) return;
      const chunks = [];
      for (let i = 0; i < deleteIds.length; i += 500) chunks.push(deleteIds.slice(i, i + 500));
      const results = await Promise.allSettled(chunks.map(chunk => api.bulkDelete(chunk)));
      results
        .filter(r => r.status === 'rejected')
        .forEach(r => console.error('Bulk delete failed:', r.reason?.message));
      const deleted = results
        .filter(r => r.status === 'fulfilled')
        .flatMap(r => r.value.deleted ?? []);
      const deletedSet = new Set(deleted);
      deleteIds.forEach(id => (deletedSet.has(id) ? setCompletedDelete(id) : clearDeleteGuard(id)));
      const failedIds = deleteIds.filter(id => !deletedSet.has(id));
      if (failedIds.length > 0) {
        const failedSet = new Set(failedIds);
        const failedMsgs = msgs.filter(msg => failedSet.has(msg.id));
        useStore.getState().restoreMessages(failedMsgs);
        unreadCountsByAccount(failedMsgs, rowUnread).forEach((count, accountId) => incrementUnread(accountId, count));
        addNotification({ type: 'error', title: t('messageList.bulkDeleted.failTitle'), body: t('messageList.bulkDeleted.failBody', { count: failedIds.length }) });
      }
      if (useStore.getState().searchQuery.trim()) {
        setSearchReloadToken(token => token + 1);
      }
    }, UNDO_COMMIT_DELAY_MS);
    pendingDeleteTimers.current.set(key, { timer, message: msgs[0], ids: deleteIds });
    addNotification({
      title: t('messageList.bulkDeleted.title', { count: deleteIds.length }),
      body: t('messageList.bulkDeleted.body'),
      onUndo: () => {
        // Already sent (the page went away and came back from the back-forward cache, or the
        // screen locked): nothing to undo.
        if (!pendingDeleteTimers.current.has(key)) return;
        undone = true;
        clearTimeout(timer);
        pendingDeleteTimers.current.delete(key);
        deleteIds.forEach(id => clearPendingDelete(id));
        useStore.getState().restoreMessages(msgs);
        unread.forEach((count, accountId) => incrementUnread(accountId, count));
      },
    });
  }, [searchHasMore, removeMessages, prefetchSearchAfterRemoval, resolveMessagesForThreadAction, decrementUnread, incrementUnread, addNotification, t]);

  const handleBulkMove = useCallback(async (ids, msgs, folder) => {
    // Selected thread rows move the whole conversation. A folder path is
    // account-specific, so scope each thread's expansion to its row's own
    // account — the server would just skip (and previously silently drop)
    // another account's copies from a folder that doesn't exist there.
    let moveIds = ids;
    let threadMsgs = [];
    try {
      const resolved = await Promise.all(msgs.map(async (m) => {
        const thread = keepDraftsApart(await resolveMessagesForThreadAction(m), m.id);
        return thread.filter(tm => tm?.account_id === m.account_id);
      }));
      threadMsgs = resolved.flat().filter(Boolean);
      moveIds = [...new Set([...ids, ...threadMsgs.map(m => m.id).filter(Boolean)])];
    } catch (err) {
      console.error('Failed to load thread for bulk move:', err.message);
    }
    const hold = holdRemoval([...msgs, ...threadMsgs, ...moveIds]);
    removeMessages(ids);
    const unread = unreadCountsByAccount(msgs);
    unread.forEach((count, accountId) => decrementUnread(accountId, count, { undoable: true }));
    setSelectedIds(new Set());
    setSelectionModeActive(false);
    setShowFolderPicker(false);
    let undone = false;
    const timer = holdUndoable(async () => {
      if (undone) return;
      try {
        const result = await api.bulkMove(moveIds, folder);
        const movedSet = new Set(result.moved ?? []);
        hold.settle(movedSet);
        const failedCount = moveIds.filter(id => !movedSet.has(id)).length;
        if (failedCount > 0) {
          const failedMsgs = msgs.filter(msg => !movedSet.has(msg.id));
          if (failedMsgs.length > 0) useStore.getState().restoreMessages(failedMsgs);
          addNotification({ title: t('messageList.bulkMoved.failTitle'), body: t('messageList.bulkMoved.failBody', { count: failedCount }) });
        } else if (msgs[0]?.account_id) {
          useStore.getState().recordRecentFolder({ accountId: msgs[0].account_id, path: folder });
        }
      } catch (err) {
        console.error('Bulk move failed:', err);
        hold.release();
        useStore.getState().restoreMessages(msgs);
        addNotification({ title: t('messageList.bulkMoved.failTitle'), body: t('messageList.bulkMoved.failBody', { count: moveIds.length }) });
      }
    }, UNDO_COMMIT_DELAY_MS);
    addNotification({
      title: t('messageList.bulkMoved.title', { count: moveIds.length }),
      body: folder,
      onUndo: () => {
        // Already sent (a flush, as the page went into the back-forward cache): nothing to undo.
        if (!releaseUndoable(timer)) return;
        undone = true;
        hold.release();
        useStore.getState().restoreMessages(msgs);
        unread.forEach((count, accountId) => incrementUnread(accountId, count));
      },
    });
  }, [removeMessages, decrementUnread, incrementUnread, resolveMessagesForThreadAction, addNotification, t]);

  const handleRowMove = useCallback((e, msg) => {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    setContextMenu({ x: rect.left, y: rect.bottom + 4, message: msg, defaultMoveView: true });
  }, []);

  const handleRowDragStart = useCallback((e, message) => {
    const { selectedIds, isThreadListRow: isThreadRow, threadFetchFolder, threadFetchUnified } = scRef.current;
    const isMulti = selectedIds.size > 1 && selectedIds.has(message.id);
    const payload = isMulti
      ? { messageIds: [...selectedIds], accountId: message.account_id }
      : { messageId: message.id, accountId: message.account_id };
    // A thread row stands for messages the client may never have loaded, so send the thread id
    // and the context needed to fetch it rather than the one visible message: dropping it would
    // otherwise move only the newest reply and leave the rest of the conversation behind.
    // Multi-select keeps the plain per-message payload — a checkbox selection is explicit about
    // what it covers, and silently widening it to whole threads would be worse than literal.
    if (!isMulti && isThreadRow?.(message)) {
      payload.threadId = message.thread_id || message.id;
      payload.threadFolder = threadFetchFolder;
      payload.threadUnified = threadFetchUnified;
    }
    e.dataTransfer.setData('application/x-mailflow-message', JSON.stringify(payload));
    e.dataTransfer.effectAllowed = 'move';
  }, []);

  const handleBulkArchive = useCallback((ids, msgs) => {
    const activeFolder = listFolder;
    const threadGuardsByRow = new Map(
      msgs
        .filter(message => isThreadListRow(message))
        .map(message => [
          message.id,
          threadGuardKey(message.thread_id || message.id, message),
        ])
        .filter(([, guard]) => Boolean(guard)),
    );
    const initialGuards = [...new Set([...ids, ...threadGuardsByRow.values()])];
    const viewKey = archiveViewKeyRef.current;

    refreshRequestRef.current.invalidate();
    initialGuards.forEach(setPendingDelete);
    removeMessages(ids);
    let unreadByAccount = new Map();
    msgs.forEach((message) => {
      const aggregateUnread = Number.parseInt(message.unread_count, 10);
      const count = isThreadListRow(message) && Number.isFinite(aggregateUnread)
        ? aggregateUnread
        : (message.is_read ? 0 : 1);
      if (count <= 0) return;
      unreadByAccount.set(message.account_id, (unreadByAccount.get(message.account_id) || 0) + count);
    });
    unreadByAccount.forEach((count, accountId) => decrementUnread(accountId, count, { undoable: true }));
    setSelectedIds(new Set());
    setSelectionModeActive(false);
    setShowFolderPicker(false);
    // Conversations read now as well, for a flush that cannot wait to read them (see flushUndoables).
    // Eight at a time, as the commit reads them.
    const early = new Map();
    const threadRows = msgs.filter(isThreadListRow);
    let previous = Promise.resolve();
    for (let offset = 0; offset < threadRows.length; offset += 8) {
      const batch = threadRows.slice(offset, offset + 8);
      const read = previous.then(() => Promise.all(batch.map(message => resolveMessagesForThreadAction(message).catch(() => null))));
      batch.forEach((message, k) => early.set(message.id, read.then(results => results[k])));
      previous = read;
    }
    const archiveAction = createUndoableCommit({
      delayMs: UNDO_COMMIT_DELAY_MS,
      commit: async ({ flushing = false } = {}) => {
        let groups;
        let targets;
        try {
          groups = await archiveTargetGroupsForRows(
            msgs,
            async message => (flushing && await early.get(message.id)) || resolveMessagesForThreadAction(message),
            activeFolder,
            isThreadListRow,
            selectedAccountId,
          );
          const seen = new Set();
          targets = groups.flatMap(group => group.targets).filter((target) => {
            if (!target?.id || seen.has(target.id)) return false;
            seen.add(target.id);
            return true;
          });
          const archiveIds = targets.map(target => target.id);
          archiveIds.forEach(setPendingDelete);

          const resolvedUnreadByAccount = unreadCountsByAccount(targets);
          const accountIds = new Set([...unreadByAccount.keys(), ...resolvedUnreadByAccount.keys()]);
          accountIds.forEach((accountId) => {
            const correction = (resolvedUnreadByAccount.get(accountId) || 0) - (unreadByAccount.get(accountId) || 0);
            if (correction > 0) decrementUnread(accountId, correction);
            else if (correction < 0) incrementUnread(accountId, -correction);
          });
          unreadByAccount = resolvedUnreadByAccount;

          groups.forEach(({ row }) => {
            if (isThreadListRow(row)) invalidateThreadCache(row.thread_id || row.id);
          });

          const result = await archiveInChunks(archiveIds, api.bulkArchive);
          if (result.error) console.error('Bulk archive chunk failed:', result.error);
          const archivedSet = new Set(result.archived);
          archiveIds.forEach(id => (archivedSet.has(id) ? setCompletedDelete(id) : clearDeleteGuard(id)));
          ids.filter(id => !seen.has(id)).forEach(clearDeleteGuard);
          groups.forEach(({ row, targets: groupTargets }) => {
            const threadGuard = threadGuardsByRow.get(row.id);
            if (!threadGuard) return;
            if (groupTargets.every(target => archivedSet.has(target.id))) setCompletedDelete(threadGuard);
            else clearDeleteGuard(threadGuard);
          });

          const failedTargets = targets.filter(target => !archivedSet.has(target.id));
          if (failedTargets.length > 0) {
            const failedVisibleRows = groups
              .filter(({ row, targets: groupTargets }) => (
                !archivedSet.has(row.id) && groupTargets.some(target => !archivedSet.has(target.id))
              ))
              .map(({ row }) => row);
            if (failedVisibleRows.length > 0) restoreMessagesIfViewCurrent(viewKey, archiveViewKeyRef, failedVisibleRows);
            unreadCountsByAccount(failedTargets).forEach((count, accountId) => incrementUnread(accountId, count));
            window.dispatchEvent(new Event('mailflow:refresh'));
            if (!result.error && result.noArchiveFolder.length) {
              addNotification({ title: t('messageList.bulkArchived.noFolderTitle'), body: t('messageList.bulkArchived.noFolderBody') });
            } else {
              addNotification({ title: t('messageList.bulkArchived.failTitle'), body: t('messageList.bulkArchived.failBody', { count: failedTargets.length }) });
            }
          }
        } catch (err) {
          console.error('Bulk archive failed:', err);
          const targetIds = targets?.map(target => target.id) || [];
          [...new Set([...initialGuards, ...targetIds])].forEach(clearDeleteGuard);
          restoreMessagesIfViewCurrent(viewKey, archiveViewKeyRef, msgs);
          unreadByAccount.forEach((count, accountId) => incrementUnread(accountId, count));
          addNotification({ title: t('messageList.bulkArchived.failTitle'), body: t('messageList.bulkArchived.failBody', { count: targets?.length || ids.length }) });
        }
      },
      undo: () => {
        initialGuards.forEach(clearDeleteGuard);
        restoreMessagesIfViewCurrent(viewKey, archiveViewKeyRef, msgs);
        unreadByAccount.forEach((count, accountId) => incrementUnread(accountId, count));
      },
    });
    addNotification({
      title: t('messageList.bulkArchived.title', { count: ids.length }),
      body: t('messageList.bulkArchived.body'),
      onUndo: archiveAction.undo,
    });
  }, [
    selectedAccountId, listFolder, threadGuardKey, isThreadListRow, resolveMessagesForThreadAction,
    removeMessages, decrementUnread, incrementUnread, invalidateThreadCache,
    addNotification, t,
  ]);

  // `resolved`: the conversation as read when the action was taken, for a flush that cannot
  // wait to read it again (see flushUndoables).
  const archiveVisibleMessage = useCallback(async (message, {
    alreadyRemoved = false,
    viewKey: actionViewKey = archiveViewKeyRef.current,
    resolved: resolvedEarly = null,
  } = {}) => {
    const threadRow = isThreadListRow(message);
    const threadId = message.thread_id || message.id;
    const activeFolder = listFolder;
    const threadGuard = threadRow ? threadGuardKey(threadId, message) : null;
    const initialGuards = [message.id, threadGuard].filter(Boolean);
    const viewKey = actionViewKey;

    refreshRequestRef.current.invalidate();
    initialGuards.forEach(setPendingDelete);
    if (!alreadyRemoved) {
      advanceSelectionAfterRemoval(message.id, true);
      removeMessage(message.id);
      if (threadRow && expandedThreadId === threadId) setExpandedThreadId(null);
    }

    const aggregateUnread = Number.parseInt(message.unread_count, 10);
    const optimisticUnread = threadRow && Number.isFinite(aggregateUnread)
      ? aggregateUnread
      : (message.is_read ? 0 : 1);
    let unreadByAccount = new Map();
    if (!alreadyRemoved && optimisticUnread > 0) decrementUnread(message.account_id, optimisticUnread);
    if (optimisticUnread > 0) unreadByAccount.set(message.account_id, optimisticUnread);

    let targets;
    try {
      const resolved = (resolvedEarly && await resolvedEarly) || await resolveMessagesForThreadAction(message);
      targets = archiveTargetsForFolder(message, resolved, activeFolder, threadRow, selectedAccountId);

      const resolvedUnreadByAccount = unreadCountsByAccount(targets);
      const accounts = new Set([...unreadByAccount.keys(), ...resolvedUnreadByAccount.keys()]);
      accounts.forEach((accountId) => {
        const correction = (resolvedUnreadByAccount.get(accountId) || 0) - (unreadByAccount.get(accountId) || 0);
        if (correction > 0) decrementUnread(accountId, correction);
        else if (correction < 0) incrementUnread(accountId, -correction);
      });
      unreadByAccount = resolvedUnreadByAccount;
    } catch (err) {
      initialGuards.forEach(clearDeleteGuard);
      restoreMessagesIfViewCurrent(viewKey, archiveViewKeyRef, [message]);
      unreadByAccount.forEach((count, accountId) => incrementUnread(accountId, count));
      addNotification({ title: t('messageList.bulkArchived.failTitle'), body: t('messageList.bulkArchived.failBody', { count: 1 }) });
      console.error('Failed to load thread for archive:', err.message);
      return;
    }

    const ids = targets.map(target => target.id);
    ids.forEach(setPendingDelete);
    try {
      const result = await archiveInChunks(ids, api.bulkArchive);
      if (result.error) console.error('Archive chunk failed:', result.error);
      const archived = new Set(result.archived);
      ids.forEach(id => (archived.has(id) ? setCompletedDelete(id) : clearDeleteGuard(id)));
      if (!archived.has(message.id)) clearDeleteGuard(message.id);

      const failed = targets.filter(target => !archived.has(target.id));
      if (threadRow) invalidateThreadCache(threadId);
      if (failed.length === 0) {
        if (threadGuard) setCompletedDelete(threadGuard);
        return;
      }

      if (threadGuard) clearDeleteGuard(threadGuard);
      unreadCountsByAccount(failed).forEach((count, accountId) => incrementUnread(accountId, count));
      if (!archived.has(message.id)) {
        restoreMessagesIfViewCurrent(viewKey, archiveViewKeyRef, [message]);
      }
      window.dispatchEvent(new Event('mailflow:refresh'));
      const noArchiveFolder = !result.error && result.noArchiveFolder.length > 0;
      addNotification({
        title: t(noArchiveFolder ? 'messageList.noArchiveFolder.title' : 'messageList.bulkArchived.failTitle'),
        body: t(noArchiveFolder ? 'messageList.noArchiveFolder.body' : 'messageList.bulkArchived.failBody', { count: failed.length }),
      });
    } catch (err) {
      [...initialGuards, ...ids].forEach(clearDeleteGuard);
      restoreMessagesIfViewCurrent(viewKey, archiveViewKeyRef, [message]);
      unreadByAccount.forEach((count, accountId) => incrementUnread(accountId, count));
      addNotification({ title: t('messageList.bulkArchived.failTitle'), body: t('messageList.bulkArchived.failBody', { count: ids.length }) });
      console.error('Archive failed:', err.message);
    }
  }, [
    isThreadListRow, selectedAccountId, listFolder, threadGuardKey, expandedThreadId,
    resolveMessagesForThreadAction, removeMessage, setExpandedThreadId,
    decrementUnread, incrementUnread, invalidateThreadCache, addNotification, t,
  ]);

  const handleBulkMarkRead = useCallback(async (ids, msgs) => {
    ids.forEach(id => cancelScheduledMarkReadFor(id));
    const markAsRead = msgs.some(m => !m.is_read);
    // A manual read state either way: a read still in flight from opening one of these no longer
    // speaks for it, so its failure cannot roll this back.
    ids.forEach(id => clearReadGuard(id));
    // Compute per-account and per-category unread deltas before mutating state
    const deltaByAccount = {};
    const deltaByCategory = {};
    msgs.forEach(msg => {
      if (!deltaByAccount[msg.account_id]) deltaByAccount[msg.account_id] = 0;
      const catKey = msg.category || 'primary';
      if (!deltaByCategory[catKey]) deltaByCategory[catKey] = 0;
      if (markAsRead && !msg.is_read) { deltaByAccount[msg.account_id]++; deltaByCategory[catKey]++; }
      if (!markAsRead && msg.is_read) { deltaByAccount[msg.account_id]++; deltaByCategory[catKey]++; }
    });
    // Optimistic update
    updateMessages(new Map(msgs.map(msg => [msg.id, { is_read: markAsRead, unread_count: markAsRead ? 0 : 1 }])));
    Object.entries(deltaByAccount).forEach(([accountId, delta]) => {
      if (delta > 0) markAsRead ? decrementUnread(accountId, delta) : incrementUnread(accountId, delta);
    });
    Object.entries(deltaByCategory).forEach(([cat, delta]) => {
      if (delta > 0) adjustCategoryCount(cat, markAsRead ? -delta : delta);
    });
    setSelectedIds(new Set());
    setSelectionModeActive(false);
    try {
      await api.bulkRead(ids, markAsRead);
    } catch (err) {
      console.error('Bulk mark read failed:', err);
      updateMessages(new Map(msgs.map(msg => [msg.id, { is_read: msg.is_read, unread_count: msg.unread_count }])));
      Object.entries(deltaByAccount).forEach(([accountId, delta]) => {
        if (delta > 0) markAsRead ? incrementUnread(accountId, delta) : decrementUnread(accountId, delta);
      });
      Object.entries(deltaByCategory).forEach(([cat, delta]) => {
        if (delta > 0) adjustCategoryCount(cat, markAsRead ? delta : -delta);
      });
    }
  }, [updateMessages, decrementUnread, incrementUnread, adjustCategoryCount]);

  // Bulk star (#434). Same optimistic shape as bulk mark-read, minus the unread-count
  // bookkeeping: stars never touch counts. Direction mirrors the single-message star and
  // bulk read convention — any unstarred message in the selection means "star them all".
  const handleBulkStar = useCallback(async (ids, msgs) => {
    const markAsStarred = msgs.some(m => !m.is_starred);
    updateMessages(new Map(msgs.map(msg => [msg.id, { is_starred: markAsStarred }])));
    setSelectedIds(new Set());
    setSelectionModeActive(false);
    try {
      await api.bulkStar(ids, markAsStarred);
    } catch (err) {
      console.error('Bulk star failed:', err);
      updateMessages(new Map(msgs.map(msg => [msg.id, { is_starred: msg.is_starred }])));
    }
  }, [updateMessages]);

  const autoMarkReadTimerRef = useRef(null);
  useEffect(() => () => cancelScheduledMarkRead(autoMarkReadTimerRef.current), []);

  // Keep refs to bulk handlers so the shortcut effect (registered once) is never stale
  const contextActionRef = useRef(null);
  const markReadOnOpenRef = useRef(null);
  // handleContextAction is not memoized, so refresh the ref every render.
  useEffect(() => { contextActionRef.current = handleContextAction; });
  const bulkDeleteRef    = useRef(handleBulkDelete);
  const bulkArchiveRef   = useRef(handleBulkArchive);
  const scheduleDeleteRef = useRef(scheduleDelete);
  useEffect(() => { bulkDeleteRef.current    = handleBulkDelete;  }, [handleBulkDelete]);
  useEffect(() => { bulkArchiveRef.current   = handleBulkArchive; }, [handleBulkArchive]);
  useEffect(() => { archiveVisibleMessageRef.current = archiveVisibleMessage; }, [archiveVisibleMessage]);
  useEffect(() => { scheduleDeleteRef.current = scheduleDelete;   }, [scheduleDelete]);

  // Subscribe to keyboard shortcut actions that belong to the message list.
  // Registered once ([] deps); all live state is read through scRef/bulkDeleteRef/bulkArchiveRef.
  useEffect(() => {
    const getState = () => useStore.getState();

    const onNext = () => {
      const { messages, searchResults, searchQuery, selectedMessageId } = getState();
      const pool = searchQuery.trim() ? searchResults : messages;
      if (!pool.length) return;
      const idx = pool.findIndex(m => m.id === selectedMessageId);
      const next = pool[idx + 1] ?? pool[0];
      selectListedMessage(useStore, next.id);
      markReadOnOpenRef.current?.(next);
    };

    const onPrev = () => {
      const { messages, searchResults, searchQuery, selectedMessageId } = getState();
      const pool = searchQuery.trim() ? searchResults : messages;
      if (!pool.length) return;
      const idx = pool.findIndex(m => m.id === selectedMessageId);
      const prev = idx <= 0 ? pool[pool.length - 1] : pool[idx - 1];
      selectListedMessage(useStore, prev.id);
      markReadOnOpenRef.current?.(prev);
    };

    const onOpen = () => {
      const { messages, selectedMessageId } = getState();
      if (selectedMessageId || !messages.length) return;
      selectListedMessage(useStore, messages[0].id);
      markReadOnOpenRef.current?.(messages[0]);
    };

    const onSelect = () => {
      const { selectedMessageId } = getState();
      if (!selectedMessageId) return;
      scRef.current.setSelectedIds(prev => {
        const next = new Set(prev);
        if (next.has(selectedMessageId)) next.delete(selectedMessageId);
        else next.add(selectedMessageId);
        return next;
      });
    };

    const onArchive = () => {
      const { messages, searchResults, searchQuery, selectedMessageId, threadMessages, selectedAccountId, addNotification } = getState();
      const pool = searchQuery.trim() ? searchResults : messages;
      const { selectedIds } = scRef.current;
      if (selectedIds.size > 0) {
        const ids = [...selectedIds];
        const msgs = pool.filter(m => selectedIds.has(m.id));
        bulkArchiveRef.current(ids, msgs);
      } else if (selectedMessageId) {
        const msg = findVisibleArchiveMessage(pool, selectedMessageId, threadMessages);
        if (!msg) return;
        // In one account's view a message opened from a notification, a link or the GTD sidebar
        // speaks for its own account (ReadingPane), even when a row's cached conversation also
        // holds it (#476). Archiving a row of another account would take that account's copies,
        // which the reading pane's own Archive leaves alone.
        const { selectedMessage: opened, parked } = resolveConversationSelection({
          selectedMessageId, pool: [...messages, ...searchResults], threadMessages,
        });
        if (selectedAccountId && parked && opened?.account_id !== msg.account_id) {
          addNotification({ title: tRef.current('message.archived.otherAccountMessage') });
          return;
        }
        // #449: through the context-action path, whose undoable wrapper delays the real
        // archive and shows the undo toast — calling archiveVisibleMessage directly
        // committed instantly, which made the keyboard's own archive the one action
        // Ctrl+Z could never take back (found by the browser smoke; every pointer
        // surface already had the toast).
        contextActionRef.current('archive', msg);
      }
    };

    const onDelete = () => {
      const { messages, searchResults, searchQuery, selectedMessageId } = getState();
      const pool = searchQuery.trim() ? searchResults : messages;
      const { selectedIds } = scRef.current;
      if (selectedIds.size > 0) {
        const ids = [...selectedIds];
        const msgs = pool.filter(m => selectedIds.has(m.id));
        bulkDeleteRef.current(ids, msgs);
      } else if (selectedMessageId) {
        const msg = pool.find(m => m.id === selectedMessageId);
        if (!msg) return;
        scheduleDeleteRef.current(msg);
      }
    };

    // #793: with rows selected, the selection bar's Mark as spam; otherwise the open message's or
    // conversation's own Spam button, which the pane showing it runs (markSpamOpen).
    const onMarkSpam = () => {
      if (scRef.current.selectedIds.size > 0) scRef.current.spamSelection?.();
      else shortcutBus.emit('markSpamOpen');
    };

    // #849: the selection bar's Move picker with rows selected; otherwise the open message's or
    // conversation's own, which the pane showing it opens (moveToFolderOpen).
    const onMoveToFolder = () => {
      if (scRef.current.selectedIds.size > 0) scRef.current.moveSelection?.();
      else shortcutBus.emit('moveToFolderOpen');
    };

    const onToggleRead = () => {
      const { messages, selectedMessageId, updateMessage, decrementUnread, incrementUnread, adjustCategoryCount } = getState();
      if (!selectedMessageId) return;
      const msg = messages.find(m => m.id === selectedMessageId);
      if (!msg) return;
      cancelScheduledMarkReadFor(msg.id);
      const newRead = !msg.is_read;
      updateMessage(selectedMessageId, { is_read: newRead });
      if (newRead) {
        decrementUnread(msg.account_id);
        adjustCategoryCount(msg.category, -1);
        const token = setPending(selectedMessageId, msg.account_id);
        api.bulkRead([selectedMessageId], true)
          .then(() => settleMarkRead(selectedMessageId, msg.account_id, token))
          .catch(err => {
            console.error('markRead failed:', err);
            failMarkRead(selectedMessageId, token);
          });
      } else {
        incrementUnread(msg.account_id);
        adjustCategoryCount(msg.category, 1);
        clearReadGuard(selectedMessageId);
        api.bulkRead([selectedMessageId], false).catch(console.error);
      }
    };

    const onMarkUnread = () => {
      const state = getState();
      const message = selectedMessage(state);
      markMessageUnread(message, {
        cancel: () => {
          if (message) {
            cancelScheduledMarkReadFor(message.id);
            clearReadGuard(message.id);
          }
          cancelScheduledMarkRead(autoMarkReadTimerRef.current);
          autoMarkReadTimerRef.current = null;
        },
        update: (id, fields) => {
          state.updateMessage(id, fields);
          state.markGtdThreadRead(message.message_id || message.id, fields.is_read);
        },
        incrementUnread: state.incrementUnread,
        decrementUnread: state.decrementUnread,
        adjustCategoryCount: state.adjustCategoryCount,
        patch: api.bulkRead,
      });
    };

    const onForward = () => {
      const state = getState();
      const message = selectedMessage(state);
      if (message) void openForwardFromMessage(message, {
        openCompose: state.openCompose, getMessageBody: api.getMessageBody,
      });
    };

    const onReplyAllFromSelection = () => {
      const state = getState();
      const message = selectedMessage(state);
      if (message) void openReplyFromMessage(message, {
        accounts: state.accounts, folders: state.folders, openCompose: state.openCompose,
        getMessageBody: api.getMessageBody, replyAll: true,
      });
    };

    const onFocusSearch = () => {
      if (window.innerWidth < 840) useStore.getState().setMobileSearchOpen(true);
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };

    // #449: Ctrl/Cmd+Z fires the newest still-pending undo — the same onUndo the visible
    // snackbar Undo button runs, so the keyboard can never undo more than the toasts offer, and
    // an expired window (toast gone, commit fired) is simply not undoable any more.
    // Notifications are stored newest-first. This supersedes GTD's own ctrl+z: a GTD
    // classification's undo is an onUndo notification like any other, so newest-wins
    // ordering now spans both systems instead of two handlers fighting over one key.
    // Removal precedes onUndo, matching the GTD handler it replaces, so a re-entrant
    // emit can never run the same undo twice.
    const onUndoAction = () => {
      const state = getState();
      const last = state.notifications.find(isUndoAvailable);
      if (!last) return;
      state.removeNotification(last.id);
      void last.onUndo();
    };

    // (GTD classify keys t/w/d are handled by the GTD plugin's runtime, not here.)
    shortcutBus.on('nextMessage',   onNext);
    shortcutBus.on('prevMessage',   onPrev);
    shortcutBus.on('openMessage',   onOpen);
    shortcutBus.on('selectMessage', onSelect);
    shortcutBus.on('archive',       onArchive);
    shortcutBus.on('delete',        onDelete);
    shortcutBus.on('markSpam',      onMarkSpam);
    shortcutBus.on('moveToFolder',  onMoveToFolder);
    shortcutBus.on('toggleRead',    onToggleRead);
    shortcutBus.on('markUnread',    onMarkUnread);
    shortcutBus.on('forward',       onForward);
    shortcutBus.on('replyAllFromSelection', onReplyAllFromSelection);
    shortcutBus.on('focusSearch',   onFocusSearch);
    shortcutBus.on('undoAction',    onUndoAction);

    return () => {
      shortcutBus.off('nextMessage',   onNext);
      shortcutBus.off('prevMessage',   onPrev);
      shortcutBus.off('openMessage',   onOpen);
      shortcutBus.off('selectMessage', onSelect);
      shortcutBus.off('archive',       onArchive);
      shortcutBus.off('delete',        onDelete);
      shortcutBus.off('markSpam',      onMarkSpam);
      shortcutBus.off('moveToFolder',  onMoveToFolder);
      shortcutBus.off('toggleRead',    onToggleRead);
      shortcutBus.off('markUnread',    onMarkUnread);
      shortcutBus.off('forward',       onForward);
      shortcutBus.off('replyAllFromSelection', onReplyAllFromSelection);
      shortcutBus.off('focusSearch',   onFocusSearch);
      shortcutBus.off('undoAction',    onUndoAction);
    };
  }, []);

  // Scroll the selected message row into view whenever selection changes.
  // block:'nearest' is a no-op when the row is already visible, so mouse clicks don't cause jumps.
  useEffect(() => {
    if (!selectedMessageId || !listRef.current) return;
    const row = listRef.current.querySelector(`[data-msgid="${selectedMessageId}"]`);
    row?.scrollIntoView({ block: 'nearest' });
  }, [selectedMessageId]);

  // #440 hover-cluster extras. Archive rides the context-action path, which already
  // carries the undo toast; snooze opens the existing context menu directly in its
  // snooze picker, anchored at the cursor — the same pattern hover-move set with
  // defaultMoveView.
  const handleHoverArchive = (e, msg) => { e.stopPropagation(); handleContextAction('archive', msg); };
  const handleHoverSnooze = (e, msg) => {
    e.stopPropagation();
    setContextMenu({ x: e.clientX, y: e.clientY, message: msg, defaultSnoozeView: true });
  };

  const handleOpenFolderPicker = useCallback(async (selectedMsgs) => {
    if (showFolderPicker) { setShowFolderPicker(false); return; }
    const accountIds = [...new Set(selectedMsgs.map(m => m.account_id))];
    if (accountIds.length !== 1) return;
    setShowFolderPicker(true);
    setPickerLoading(true);
    try {
      const data = await api.getFolders(accountIds[0]);
      setPickerFolders(Array.isArray(data) ? data : (data.folders || []));
    } catch (err) {
      console.error('Failed to load folders:', err);
    } finally {
      setPickerLoading(false);
    }
  }, [showFolderPicker]);
  // ─────────────────────────────────────────────────────────────

  const handleContextAction = async (action, message, data) => {
    switch (action) {
      case 'open':
        handleSelect(message);
        break;
      case 'openWindow':
        handleOpenInWindow(message);
        break;
      case 'markRead': {
        const uc = parseInt(message.unread_count);
        const threadUnread = Number.isFinite(uc) && uc > 0;
        if (!message.is_read || threadUnread) {
          await setMessagesReadState(message, true);
        }
        break;
      }
      case 'markUnread': {
        const uc = parseInt(message.unread_count);
        const needsMarkUnread = message.is_read || (Number.isFinite(uc) && uc === 0);
        if (needsMarkUnread) {
          await setMessagesReadState(message, false);
        }
        break;
      }
      case 'toggleStar': {
        const newVal = !isStarredRow(message);
        await setMessagesStarredState(message, newVal);
        break;
      }
      case 'reply':
      case 'replyAll':
        await openReplyFromMessage(message, {
          accounts,
          folders: useStore.getState().folders,
          openCompose,
          getMessageBody: api.getMessageBody,
          replyAll: action === 'replyAll',
        });
        break;
      case 'forward':
        await openForwardFromMessage(message, {
          openCompose,
          getMessageBody: api.getMessageBody,
        });
        break;
      case 'forwardAsAttachment':
        openForwardAsAttachmentFromMessage(message, { openCompose });
        break;
      case 'bulkSelect':
        setSelectedIds(new Set([message.id]));
        break;
      case 'archive': {
        const archived = message;
        const archiveMessage = archiveVisibleMessageRef.current;
        if (!archiveMessage) break;
        const threadRow = isThreadListRow(archived);
        const threadId = archived.thread_id || archived.id;
        const threadGuard = threadRow ? threadGuardKey(threadId, archived) : null;
        const guards = [archived.id, threadGuard].filter(Boolean);
        const viewKey = archiveViewKeyRef.current;

        refreshRequestRef.current.invalidate();
        guards.forEach(setPendingDelete);
        advanceSelectionAfterRemoval(archived.id);
        removeMessage(archived.id);
        if (threadRow && expandedThreadId === threadId) setExpandedThreadId(null);
        const aggregateUnread = Number.parseInt(archived.unread_count, 10);
        const optimisticUnread = threadRow && Number.isFinite(aggregateUnread)
          ? aggregateUnread
          : (archived.is_read ? 0 : 1);
        if (optimisticUnread > 0) decrementUnread(archived.account_id, optimisticUnread, { undoable: true });
        // The conversation read now as well, for a flush that cannot wait to read it (see flushUndoables).
        const early = threadRow ? resolveMessagesForThreadAction(archived).catch(() => null) : null;
        const archiveAction = createUndoableCommit({
          delayMs: UNDO_COMMIT_DELAY_MS,
          commit: async ({ flushing = false } = {}) => {
            guards.forEach(clearDeleteGuard);
            await archiveMessage(archived, { alreadyRemoved: true, viewKey, ...(flushing ? { resolved: early } : {}) });
          },
          undo: () => {
            guards.forEach(clearDeleteGuard);
            restoreMessagesIfViewCurrent(viewKey, archiveViewKeyRef, [archived]);
            if (optimisticUnread > 0) incrementUnread(archived.account_id, optimisticUnread);
          },
        });
        addNotification({
          title: t('message.archived.title'),
          body: archived.subject || t('common.noSubject'),
          onUndo: archiveAction.undo,
        });
        break;
      }
      case 'moveTo': {
        const folder = data;
        if (!folder) break;
        // If multiple messages are checked and the right-clicked message is among them,
        // delegate to handleBulkMove so all selected messages are moved together.
        if (selectedIds.size > 1 && selectedIds.has(message.id)) {
          const bulkMsgs = displayMessages.filter(m => selectedIds.has(m.id));
          handleBulkMove([...selectedIds], bulkMsgs, folder);
          // handleBulkMove already clears the selection internally.
          break;
        }
        const moved = message;
        let moveMessages;
        try {
          moveMessages = keepDraftsApart(await resolveMessagesForThreadAction(message), message.id);
        } catch (err) {
          console.error('Failed to load thread for move:', err.message);
          addNotification({ title: t('message.moved.failTitle'), body: t('message.moved.failBody') });
          break;
        }
        // A folder path is account-specific: a thread can span accounts (and
        // always includes Sent copies), and the server skips messages whose
        // account lacks the destination folder. Scope the move to the
        // right-clicked message's account so nothing is silently dropped.
        moveMessages = moveMessages.filter(msg => msg?.account_id === moved.account_id);
        const moveIds = [...new Set(moveMessages.map(msg => msg.id).filter(Boolean))];
        if (!moveIds.length) moveIds.push(moved.id);
        const moveHold = holdRemoval([moved, ...moveMessages, ...moveIds]);
        removeMessage(moved.id);
        if (!moved.is_read) decrementUnread(moved.account_id, 1, { undoable: true });
        // Remove the moved message from the selection so the action bar doesn't
        // stay around claiming "X selected" for messages that are no longer here.
        if (selectedIds.has(moved.id)) {
          const next = new Set(selectedIds);
          next.delete(moved.id);
          setSelectedIds(next);
          if (next.size === 0) setSelectionModeActive(false);
        }
        let moveUndone = false;
        const moveTimer = holdUndoable(async () => {
          if (moveUndone) return;
          try {
            const result = await api.bulkMove(moveIds, folder);
            // The server reports per-message success (200 even when some IMAP
            // moves fail or are skipped) — surface partial failures instead of
            // letting the thread silently reappear on the next sync.
            const movedSet = new Set(result.moved ?? []);
            moveHold.settle(movedSet);
            const failedCount = moveIds.filter(id => !movedSet.has(id)).length;
            if (failedCount > 0) {
              if (!movedSet.has(moved.id)) {
                useStore.getState().restoreMessages([moved]);
                if (!moved.is_read) incrementUnread(moved.account_id);
              }
              addNotification({ type: 'error', title: t('message.moved.failTitle'), body: t('messageList.bulkMoved.failBody', { count: failedCount }) });
            } else {
              useStore.getState().recordRecentFolder({ accountId: moved.account_id, path: folder });
            }
          } catch (err) {
            console.error('Move failed:', err.message);
            moveHold.release();
            useStore.getState().restoreMessages([moved]);
            if (!moved.is_read) incrementUnread(moved.account_id);
            addNotification({ title: t('message.moved.failTitle'), body: t('message.moved.failBody') });
          }
        }, UNDO_COMMIT_DELAY_MS);
        addNotification({
          title: t('message.moved.title'),
          body: folder,
          onUndo: () => {
            // Already sent (a flush, as the page went into the back-forward cache): nothing to undo.
            if (!releaseUndoable(moveTimer)) return;
            moveUndone = true;
            moveHold.release();
            useStore.getState().restoreMessages([moved]);
            if (!moved.is_read) incrementUnread(moved.account_id);
          },
        });
        break;
      }
      case 'snooze': {
        const snoozedMsg = message;
        const untilIso = data;
        if (!untilIso) break;
        // A thread row stands for the conversation's messages in this folder, some of which only
        // the subject grouped with it (#923). Check the live row before sending companion ids:
        // a stale expansion or an empty reply must not silently snooze just part of the thread.
        const threadRow = isThreadListRow(snoozedMsg);
        const threadId = snoozedMsg.thread_id || snoozedMsg.id;
        const companionsRead = threadRow
          ? api.getThread(threadId, snoozedMsg.folder, isUnified).then(({ messages }) => {
            const anchor = messages?.find(m => m.id === snoozedMsg.id && m.account_id === snoozedMsg.account_id
              && m.folder === snoozedMsg.folder && !m.is_draft);
            if (!anchor) throw new Error('Snooze target is no longer in the conversation');
            return snoozeCompanions(messages, anchor).map(m => m.id);
          })
          : Promise.resolve([]);
        const aggregateUnread = Number.parseInt(snoozedMsg.unread_count, 10);
        const snoozeUnread = threadRow && Number.isFinite(aggregateUnread)
          ? aggregateUnread : (snoozedMsg.is_read ? 0 : 1);
        // Held like the other actions (#860): a list fetched before the request lands still has the
        // row, and showed it again until the next reload.
        const viewKey = archiveViewKeyRef.current;
        refreshRequestRef.current.invalidate();
        const snoozeHold = holdRemoval([snoozedMsg, threadRow &&
          threadDeleteGuardKey(threadId, snoozedMsg.folder, snoozedMsg.account_id)]);
        removeMessage(snoozedMsg.id);
        if (threadRow && expandedThreadId === threadId) setExpandedThreadId(null);
        if (snoozeUnread > 0) decrementUnread(snoozedMsg.account_id, snoozeUnread);
        if (selectedIds.has(snoozedMsg.id)) {
          const next = new Set(selectedIds);
          next.delete(snoozedMsg.id);
          setSelectedIds(next);
          if (next.size === 0) setSelectionModeActive(false);
        }
        addNotification({ title: t('message.snoozed.title'), body: snoozedMsg.subject || t('common.noSubject') });
        companionsRead.then(withIds => api.snoozeMessage(snoozedMsg.id, untilIso, withIds)).then(() => {
          snoozeHold.settle();
          if (threadRow) invalidateThreadCache(threadId);
          return refreshCounts();
        }).catch(err => {
          console.error('Snooze failed:', err.message);
          snoozeHold.release();
          restoreMessagesIfViewCurrent(viewKey, archiveViewKeyRef, [snoozedMsg]);
          if (snoozeUnread > 0) incrementUnread(snoozedMsg.account_id, snoozeUnread);
          addNotification({ title: t('message.snoozed.failTitle'), body: t('message.snoozed.failBody') });
        });
        break;
      }
      case 'unsnooze': {
        unsnooze(message, {
          t,
          before: (m) => {
            if (!selectedIds.has(m.id)) return;
            const next = new Set(selectedIds);
            next.delete(m.id);
            setSelectedIds(next);
            if (next.size === 0) setSelectionModeActive(false);
          },
        });
        break;
      }
      case 'changeSnooze': {
        if (data) changeSnooze(message, data, { t });
        break;
      }
      case 'createRuleFromMessage': {
        const store = useStore.getState();
        store.setRulesPreFill({ fromEmail: message.from_email, fromName: message.from_name });
        store.setAdminTab('rules');
        store.setShowAdmin(true);
        break;
      }
      case 'addToBlockList': {
        const email = message.from_email;
        if (!email) break;
        api.addToBlockList(email).then(() => {
          addNotification({ title: t('blockList.blocked'), body: email });
        }).catch(() => {
          addNotification({ title: t('blockList.errorAdd'), body: email });
        });
        break;
      }
      case 'delete':
        if (selectedIds.size > 1 && selectedIds.has(message.id)) {
          const bulkMsgs = displayMessages.filter(m => selectedIds.has(m.id));
          handleBulkDelete([...selectedIds], bulkMsgs);
        } else {
          scheduleDelete(message);
        }
        break;
      case 'markSpam': {
        // Bulk when more than one message is selected and the right-clicked
        // message is among them; otherwise just the single message.
        const targets = (selectedIds.size > 1 && selectedIds.has(message.id))
          ? displayMessages.filter(m => selectedIds.has(m.id))
          : [message];
        performSpamLabel(targets, 'spam');
        // The action bar should not claim "X selected" for messages that have
        // just been queued for move-to-Junk. Clear the selection (handleBulk*
        // already does this; performSpamLabel doesn't, because it's shared
        // with the single-message toolbar path which never had a selection).
        if (selectedIds.has(message.id)) clearSelection();
        break;
      }
      case 'markHam': {
        const targets = (selectedIds.size > 1 && selectedIds.has(message.id))
          ? displayMessages.filter(m => selectedIds.has(m.id))
          : [message];
        performSpamLabel(targets, 'ham');
        if (selectedIds.has(message.id)) clearSelection();
        break;
      }
      case 'setCategory': {
        // Stored as chosen, 'primary' included, as the server does (#489).
        const newCategory = data || 'primary';
        try {
          await api.setMessageCategory(message.id, newCategory);
          const inFilteredView = categorizationActive && activeCategory && activeCategory !== (newCategory || 'primary');
          if (inFilteredView) {
            removeMessage(message.id);
          } else {
            updateMessage(message.id, { category: newCategory });
          }
          // Refresh category counts badge
          const countParams = selectedAccountId ? { accountId: selectedAccountId } : {};
          api.getCategoryCounts(countParams).then(d => setCategoryCounts(d.counts || {}, d.totals)).catch(() => {});
        } catch (err) {
          console.error('setCategory failed:', err?.message);
        }
        break;
      }
      case 'setCategoryAlways': {
        // "Always for this sender/domain" (#490): every loaded inbox message from that sender moves
        // with it, and leaves a category tab it no longer belongs to.
        const category = data?.category;
        const saved = await saveSenderCategory(message, data?.scope, category, {
          t, api, getState: useStore.getState,
          onMatch: loaded => {
            if (categorizationActive && activeCategory && activeCategory !== category) removeMessage(loaded.id);
            else updateMessage(loaded.id, { category });
          },
        });
        if (saved) {
          const countParams = selectedAccountId ? { accountId: selectedAccountId } : {};
          api.getCategoryCounts(countParams).then(d => setCategoryCounts(d.counts || {}, d.totals)).catch(() => {});
        }
        break;
      }
      default:
        break;
    }
  };
  const handleThreadMarkRead = (e, message) => {
    e.stopPropagation();
    const uc = parseInt(message.unread_count);
    const hasUnreadInThread = Number.isFinite(uc) && uc > 0;
    handleContextAction(hasUnreadInThread ? 'markRead' : 'markUnread', message);
  };

  const isDraftsFolder = (() => {
    // All Drafts (#856): each draft opens in its own account's composer (handleSelect).
    if (!selectedAccountId) return isRoleViewList && selectedFolder === 'role:drafts';
    const account = accounts.find(a => a.id === selectedAccountId);
    if (!account) return false;
    if (account.folder_mappings?.drafts && account.folder_mappings.drafts === selectedFolder) return true;
    const folderList = folders[selectedAccountId] || [];
    const folderInfo = folderList.find(f => f.path === selectedFolder);
    return folderInfo?.special_use === '\\Drafts';
  })();

  const formatAddressArray = (arr) => {
    if (!Array.isArray(arr)) return [];
    return arr.map(a => {
      if (typeof a === 'string') return a;
      const addr = a.address || a.email || '';
      return (a.name && addr) ? `${a.name} <${addr}>` : (addr || a.name || '');
    }).filter(Boolean);
  };

  const handleSelect = async (message) => {
    if (isDraftsFolder) {
      try {
        const [bodyData, bcc] = await Promise.all([
          // Images unblocked, through MailFlow's proxy: a draft opened with them blocked was
          // saved back with the placeholders, losing the quoted email's images for good. The
          // composer saves and sends the proxy URLs as the draft's own references.
          api.getMessageBody(message.id, true),
          api.getMessageBcc(message.id).then(r => r.bcc, err => {
            console.error('Failed to read draft Bcc:', err.message);
            return null;
          }),
        ]);
        // The Bcc exists only in the draft itself, and saving the reopened draft replaces that
        // copy. Opening it for editing with an empty Bcc is what used to erase it, so when the Bcc
        // cannot be read the draft opens read-only instead.
        if (!Array.isArray(bcc)) {
          addNotification({ type: 'error', title: t('messageList.draftBcc.failTitle'), body: t('messageList.draftBcc.failBody') });
          selectListedMessage(useStore, message.id);
          return;
        }
        // A saved draft is one document: body, signature, then any quoted text. Handing all of
        // it over as the body left the signature inline AND had compose render a fresh one, so
        // every save/reopen cycle added another copy (#432). Lift the signature back out, or
        // suppress compose's own when it is present but cannot be lifted safely.
        const raw = bodyData.html || bodyData.text || '';
        const { body, signature, inline } = bodyData.html
          ? splitDraftSignature(raw)
          : { body: raw, signature: null, inline: false };
        openCompose({
          accountId: message.account_id,
          draftUid: message.uid,
          draftFolder: message.folder,
          to: formatAddressArray(message.to_addresses),
          cc: formatAddressArray(message.cc_addresses),
          // { name, email } objects rather than formatted strings, so compose quotes a display
          // name that contains a comma instead of splitting it into two recipients (#224).
          bcc,
          subject: message.subject || '',
          body,
          bodyIsHtml: !!bodyData.html,
          inReplyTo: message.in_reply_to || undefined,
          references: message.thread_references || undefined,
          ...(signature !== null ? { signature } : inline ? { signature: '' } : {}),
          // Saving the reopened draft replaces it, and compose saves no attachments, so a draft
          // with any opened as if it had none lost them on the next save.
          ...draftAttachmentFields(message, bodyData),
        });
      } catch (err) {
        console.error('Failed to open draft:', err.message);
        selectListedMessage(useStore, message.id);
      }
      return;
    }
    recentMessageOpenUntilRef.current = Date.now() + 1500;
    api.getMessageBody(message.id).catch(() => {});
    selectListedMessage(useStore, message.id);
    listRef.current?.focus({ preventScroll: true });
    markMessageReadOnOpen(message);
  };

  // An advance after a delete, archive or move anywhere (the panes included) opens the next row
  // exactly as a click does (utils/listSelection.js). In Drafts a click opens the composer, so
  // there the advance only moves the highlight, as it always has.
  const rowOpenerRef = useRef(null);
  rowOpenerRef.current = (row) => {
    if (isDraftsFolder) { selectListedMessage(useStore, row.id); return; }
    handleSelect(row);
  };
  useEffect(() => registerRowOpener(row => rowOpenerRef.current?.(row)), []);

  const markConversationReadOnOpen = async (message) => {
    const userId = useStore.getState().user?.id;
    const isCurrentSession = () => {
      const { user, isLocked } = useStore.getState();
      return user?.id === userId && !isLocked;
    };
    const intent = reserveReadIntent();
    try {
      const members = await resolveMessagesForThreadAction(message);
      if (!isCurrentSession()) return;
      // A failed lookup falls back to the list row. Its aggregate is not a message state.
      if (members.length === 1 && members[0] === message) return;
      const unread = guardReads(members).filter(msg => !msg.is_read);
      if (!unread.length) return;

      const setRead = (targets, read) => {
        if (!targets.length) return;
        const ids = new Set(targets.map(msg => msg.id));
        const state = useStore.getState();
        const row = state.messages.find(msg => msg.id === message.id);
        if (row) {
          const delta = read ? -targets.length : targets.length;
          const unreadCount = Number.parseInt(row.unread_count, 10) || 0;
          updateMessage(row.id, {
            is_read: ids.has(row.id) ? read : row.is_read,
            unread_count: Math.max(0, unreadCount + delta),
          });
        }
        const cached = useStore.getState().threadMessages[message.thread_id];
        if (cached) setThreadMessages(message.thread_id, cached.map(msg => (
          ids.has(msg.id) ? { ...msg, is_read: read } : msg
        )));
        for (const msg of targets) {
          if (read) decrementUnread(msg.account_id);
          else incrementUnread(msg.account_id);
          adjustCategoryCount(msg.category, read ? -1 : 1);
        }
      };

      // The bulk endpoint accepts up to 500 ids per request.
      for (let offset = 0; offset < unread.length && isCurrentSession(); offset += 500) {
        const batch = unread.slice(offset, offset + 500).filter(msg => !readIntentSince(msg.id, intent));
        if (!batch.length) continue;
        const tokens = batch.map(msg => {
          cancelScheduledMarkReadFor(msg.id);
          return setPending(msg.id, msg.account_id);
        });
        setRead(batch, true);
        try {
          await api.bulkRead(batch.map(msg => msg.id), true, { since: intent });
          batch.forEach((msg, i) => settleMarkRead(msg.id, msg.account_id, tokens[i]));
        } catch (error) {
          console.error('Conversation read failed:', error.message);
          // A partial NAVER response explicitly identifies the members that did save.
          const confirmed = new Set(error.code === 'IMAP_READ_UNCONFIRMED' ? error.updated : []);
          const failed = batch.filter((msg, i) => {
            if (confirmed.has(msg.id)) {
              settleMarkRead(msg.id, msg.account_id, tokens[i]);
              return false;
            }
            return failMarkRead(msg.id, tokens[i]);
          });
          if (isCurrentSession()) setRead(failed, false);
        }
      }
    } catch (error) {
      console.error('Failed to load the conversation to mark it read:', error.message);
    } finally {
      releaseReadIntent(intent);
    }
  };

  // Mark a message read when it is opened, honoring the manual/delay/instant setting.
  // Shared by the main-pane selection (handleSelect) and the detached-window open
  // path (#219) so both routes behave identically.
  const markMessageReadOnOpen = (message) => {
    cancelScheduledMarkRead(autoMarkReadTimerRef.current);
    autoMarkReadTimerRef.current = null;
    if (markReadBehavior === 'manual') return;
    // A read head (often a sent reply) can still represent unread messages.
    const othersUnread = isThreadListRow(message)
      && Number.parseInt(message.unread_count, 10) > (message.is_read ? 0 : 1);
    if (message.is_read && !othersUnread) return;
    const prevUnread = message.unread_count;
    const doMarkRead = () => {
      if (othersUnread) {
        void markConversationReadOnOpen(message);
        return;
      }
      updateMessage(message.id, { is_read: true, unread_count: 0 });
      decrementUnread(message.account_id);
      adjustCategoryCount(message.category, -1);
      const token = setPending(message.id, message.account_id);
      api.bulkRead([message.id], true)
        .catch(error => {
          if (error.code === 'IMAP_READ_UNCONFIRMED') throw error;
          return api.bulkRead([message.id], true);
        })
        .then(() => settleMarkRead(message.id, message.account_id, token))
        .catch(e => {
          console.error('markRead failed:', e.message);
          if (!failMarkRead(message.id, token)) return;
          updateMessage(message.id, { is_read: false, unread_count: prevUnread });
          incrementUnread(message.account_id);
          adjustCategoryCount(message.category, 1);
        });
    };
    if (markReadBehavior === 'delay') {
      autoMarkReadTimerRef.current = scheduleMarkReadTimer(message.id, doMarkRead, (markReadDelay || 1) * 1000);
    } else {
      doMarkRead();
    }
  };

  markReadOnOpenRef.current = markMessageReadOnOpen;

  // Open a message in a detached floating window (#219). Warms the body cache and marks
  // it read (like a normal open) without disturbing the main-pane selection.
  const handleOpenInWindow = (message) => {
    if (!message || isMobile) return;
    openMessageWindow(message.id);
    api.getMessageBody(message.id).catch(() => {});
    markMessageReadOnOpen(message);
  };

  // Row click selects and opens the newest message in the reading pane, but leaves the
  // thread collapsed. Expansion is driven only by the count/chevron via handleThreadToggle.
  const handleThreadClick = (message) => {
    handleSelect(message);
  };

  const handleThreadToggle = async (message) => {
    const tid = message.thread_id || message.id;
    if (!message.thread_id || (message.message_count || 1) <= 1) {
      return;
    }
    if (expandedThreadId === tid) {
      setExpandedThreadId(null);
      return;
    }
    setExpandedThreadId(tid);
    if (!threadMessages[tid]) {
      const loadVersion = currentThreadLoadVersion(threadLoadVersionsRef.current, tid);
      setLoadingThread(tid);
      try {
        const effectiveFolder = selectedAccountId ? selectedFolder : 'INBOX';
        const data = await api.getThread(tid, effectiveFolder, isUnified);
        const msgs = data.messages || [];
        if (isCurrentThreadLoad(threadLoadVersionsRef.current, tid, loadVersion)) {
          setThreadMessages(tid, msgs);
        }
      } catch (err) {
        console.error('Failed to load thread:', err);
      } finally {
        if (isCurrentThreadLoad(threadLoadVersionsRef.current, tid, loadVersion)) {
          setLoadingThread(null);
        }
      }
    }
  };


  const selectedFolderCounts = folders[selectedAccountId]?.find(f => f.path === selectedFolder);
  // A role folder reads as the sidebar names it: the "Deleted Items" it labels Trash is Trash here
  // too (#623). Other folders keep their path.
  const folderLabel = folderRole(selectedFolderCounts || { path: selectedFolder }, selectedAccount?.folder_mappings)
    ? folderDisplayNameForPath(selectedFolder, t, selectedAccount?.folder_mappings, folders[selectedAccountId])
    : selectedFolder;
  const label = searchQuery.trim()
    ? `Search: "${searchQuery}"`
    : isSnoozedView ? t('sidebar.snoozed') : isRoleViewList ? t(ROLE_VIEW_LABELS[selectedFolder])
      : isUnified ? t('sidebar.allInboxes') : folderLabel;
  // The scope note names the folder as the header does outside a search.
  const searchScopeLabel = isSnoozedView ? t('sidebar.snoozed') : folderLabel;
  const offerAllFolders = !allFolderSearchSkips(selectedFolderCounts, selectedFolder);

  // A role view's counts are its folders' (roleViewFolders, from the list).
  const roleViewFolderCounts = isRoleViewList
    ? (roleViewFolders || []).map(rf => folders[rf.accountId]?.find(f => f.path === rf.path))
    : [];
  const headerUnread = isSnoozedView && isUnified ? 0
    : isRoleViewList ? roleViewFolderCounts.reduce((sum, f) => sum + (f?.unread_count || 0), 0)
    : isUnified ? unreadCounts.total
    : selectedFolder === 'INBOX' ? unreadCounts.byAccount[selectedAccountId] ?? 0
      : selectedFolderCounts?.unread_count ?? 0;
  // Paging totals count cached results (threads/categories can be subsets). The
  // unfiltered mailbox header instead shows independently observed server membership.
  const headerSamples = isSnoozedView && isUnified ? []
    : isRoleViewList
    ? roleViewFolderCounts.map(f => ({ totalCount: f?.total_count, known: f?.counts_known, stale: f?.counts_stale }))
    : isUnified
    ? accounts.filter(isAccountInUnifiedInbox).map(a => unreadCounts.snapshots?.[a.id])
    : selectedFolder === 'INBOX' ? [unreadCounts.snapshots?.[selectedAccountId]]
      : [{ totalCount: selectedFolderCounts?.total_count, known: selectedFolderCounts?.counts_known, stale: selectedFolderCounts?.counts_stale }];
  const headerCountKnown = headerSamples.length > 0 && headerSamples.every(s => s?.known && s.totalCount != null);
  const headerCountStale = headerSamples.some(s => !s?.known || s?.stale);
  const headerServerTotal = headerSamples.reduce((sum, s) => sum + (s?.totalCount || 0), 0);
  // A category tab lists one category, whether categorization is on everywhere or for this account.
  const filteredCount = unreadOnly || (activeCategory && categorizationActive && selectedFolder === 'INBOX');

  // Derived bulk-selection values (computed fresh each render, no stale closure risk)
  const selectionMode = selectedIds.size > 0 || selectionModeActive;
  // A row's body loads while the mouse rests on it, so the click shows it at once (#677).
  const hoverPrefetch = useHoverPrefetch({ enabled: !isMobile && !selectionMode });
  useMessageMetadata(searchQuery.trim() ? searchResults : messages);
  useVisiblePreviews({ listRef, ids: (searchQuery.trim() ? searchResults : messages).map(m => m.id).join(','), enabled: showMessagePreviews && !selectionMode && !showGtdTab });
  const selectedMsgs = displayMessages.filter(m => selectedIds.has(m.id));
  const selectedCount = selectedIds.size;
  const allSelected = displayMessages.length > 0 && selectedIds.size === displayMessages.length;
  const selectedAccountIds = [...new Set(selectedMsgs.map(m => m.account_id))];
  const canMove = selectedAccountIds.length === 1;
  const bulkMarkAsRead = selectedCount === 0 || selectedMsgs.some(m => !m.is_read);
  const bulkMarkAsStarred = selectedCount === 0 || selectedMsgs.some(m => !m.is_starred);
  const bulkMoveAccount = accounts.find(a => a.id === selectedMsgs[0]?.account_id);
  // The More menu offers Mark as spam, or Not spam when every selected message is in spam.
  // An account whose folders have not loaded is unknown unless it maps a spam folder itself.
  const bulkSpam = selectionSpamAction(selectedMsgs, acct => {
    const account = accounts.find(a => a.id === acct);
    if (!folders[acct] && !account?.folder_mappings?.spam) return null;
    return spamFolderPaths(account, folders[acct]);
  });
  // Folder lists load with the sidebar only for expanded accounts, so in All Inboxes the
  // selected accounts' lists are often missing. Load them when the menu opens.
  useEffect(() => {
    if (!showBulkMore) return;
    const missing = [...new Set(selectedMsgs.map(m => m.account_id))].filter(acct => !useStore.getState().folders[acct]);
    missing.forEach(acct => {
      api.getFolders(acct).then(f => setFolders(acct, f)).catch(() => {});
    });
  }, [showBulkMore, selectedAccountIds.join(','), setFolders]); // eslint-disable-line react-hooks/exhaustive-deps
  const handleBulkSpam = () => {
    if (!bulkSpam.enabled) return;
    setShowBulkMore(false);
    performSpamLabel(selectedMsgs, bulkSpam.action);
    clearSelection();
  };
  // The move shortcut on a selection (#849): the Move button's picker, when the button can move
  // them (one account); never a second press that would close it.
  scRef.current.moveSelection = () => {
    if (canMove && !showFolderPicker) handleOpenFolderPicker(selectedMsgs);
  };
  // The spam shortcut on a selection (#793): Mark as spam where the selection bar offers it, never
  // Not spam. Accounts whose folders have not loaded are loaded first, and asked about once more.
  // Read from the store at the time, as the folder lists it loads land there before any re-render.
  scRef.current.spamSelection = (retry = true) => {
    const { selectedIds: ids, displayMessages: shown } = scRef.current;
    const chosen = shown.filter(m => ids.has(m.id));
    const state = useStore.getState();
    const verdict = selectionSpamAction(chosen, acct => {
      const account = state.accounts.find(a => a.id === acct);
      if (!state.folders[acct] && !account?.folder_mappings?.spam) return null;
      return spamFolderPaths(account, state.folders[acct]);
    });
    if (verdict.action === 'spam' && verdict.enabled) {
      setShowBulkMore(false);
      performSpamLabel(chosen, 'spam');
      clearSelection();
      return;
    }
    if (!retry || !verdict.pending) return;
    Promise.all([...new Set(chosen.map(m => m.account_id))].map(loadAccountFolders))
      .then(() => scRef.current.spamSelection?.(false));
  };
  // messages are the selected rows as shown: a thread row is its representative message, not
  // expanded to every member the way handleBulkMove expands it. A plugin that needs every member
  // resolves them itself.
  const bulkMovePluginSections = usePluginCollected('move-picker-sections', {
    account: bulkMoveAccount, messages: selectedMsgs, currentFolder: selectedFolder,
    onClose: () => setShowFolderPicker(false), t,
  });
  // The bulk picker only opens for one account's messages. Built only while it is open, since
  // the list re-renders far more often than the picker is used.
  const bulkMoveSections = showFolderPicker ? buildMovePickerSections({
    folders: pickerFolders, recents: recentFolders, favorites: favoriteFolders,
    pluginSections: bulkMovePluginSections, accountId: selectedMsgs[0]?.account_id,
    currentFolder: selectedFolder, query: pickerSearch,
  }) : [];
  const bulkMoveFoldersEmpty = movePickerFoldersEmpty(bulkMoveSections, pickerFolders);
  const closeBulkPickerAfterAction = () => { setShowFolderPicker(false); clearSelection(); };

  const desktopSearch = (
        <div className="material-search" style={{ position: 'relative' }}>
          <div style={{
            position: 'absolute', left: 10, top: '50%',
            transform: 'translateY(-50%)', color: 'var(--text-tertiary)',
            pointerEvents: 'none',
          }}>
            <MaterialIcon name="search" />
          </div>
          <MaterialInput
            ref={searchInputRef}
            type="text"
            placeholder={t('messageList.search')}
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            onKeyDown={leaveSearchOnEscape}
            style={{
              width: '100%', padding: '8px 10px 8px 32px',
              background: 'var(--bg-tertiary)', border: '1px solid var(--border)',
              borderRadius: 'var(--md-sys-shape-corner-small)', color: 'var(--text-primary)', fontSize: 'var(--md-sys-typescale-body-medium-size)',
              outline: 'none', boxSizing: 'border-box',
            }}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
          />
          {searchQuery && (
            <MaterialButton variant="icon"
              onClick={() => setSearchQuery('')}
              style={{
                position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)',
                background: 'none', border: 'none', color: 'var(--text-tertiary)',
                cursor: 'pointer', padding: 2, display: 'flex',
              }}
            >
              <MaterialIcon name="close" />
            </MaterialButton>
          )}

          {/* Operator hints — shown when focused with an empty query */}
          {searchFocused && !searchQuery && (
            <div style={{
              position: 'absolute', top: 'calc(100% + 6px)', left: 0, right: 0, zIndex: 100,
              background: 'var(--bg-elevated, var(--bg-secondary))',
              border: '1px solid var(--border)',
              borderRadius: 'var(--md-sys-shape-corner-small)',
              boxShadow: '0 6px 20px rgba(0,0,0,0.25)',
              padding: '10px 12px',
            }}>
              <div style={{ fontSize: 'var(--md-sys-typescale-body-small-size)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--text-tertiary)', marginBottom: 8 }}>
                {t('messageList.searchHelp.title')}
              </div>
              {[
                { op: 'from:amazon',      desc: t('messageList.searchHelp.from') },
                { op: 'subject:invoice',  desc: t('messageList.searchHelp.subject') },
                { op: 'to:john',          desc: t('messageList.searchHelp.to') },
                { op: 'has:attachment',   desc: t('messageList.searchHelp.hasAttachment') },
                { op: 'is:unread',        desc: t('messageList.searchHelp.isUnread') },
                { op: 'is:starred',       desc: t('messageList.searchHelp.isStarred') },
                { op: 'after:2024-01-01', desc: t('messageList.searchHelp.after') },
                { op: 'before:2024-12-31',desc: t('messageList.searchHelp.before') },
                { op: 'in:all',           desc: t('messageList.searchHelp.inAll') },
                { op: '-from:amazon',     desc: t('messageList.searchHelp.negate') },
              ].map(({ op, desc }) => (
                <div
                  key={op}
                  onMouseDown={e => { e.preventDefault(); setSearchQuery(op.endsWith(':') ? op : op.split(':')[0] + ':'); searchInputRef.current?.focus(); }}
                  style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                    padding: '3px 0', cursor: 'pointer', borderRadius: 'var(--md-sys-shape-corner-extra-small)',
                  }}
                >
                  <code style={{ fontSize: 'var(--md-sys-typescale-body-small-size)', color: 'var(--accent)', fontFamily: 'monospace' }}>{op}</code>
                  <span style={{ fontSize: 'var(--md-sys-typescale-body-small-size)', color: 'var(--text-tertiary)' }}>{desc}</span>
                </div>
              ))}
              <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--border-subtle)', fontSize: 'var(--md-sys-typescale-body-small-size)', color: 'var(--text-tertiary)' }}>
                {t('messageList.searchHelp.tip')} <code style={{ fontFamily: 'monospace' }}>from:amazon invoice</code>
              </div>
            </div>
          )}
        </div>
  );

  return (
    <div className="material-list" data-list-first={listFirst || undefined} id="material-mail-list" tabIndex={-1} style={{
      width: isMobile || isColumn || listFirst ? '100%' : 'var(--list-width)',
      minWidth: isMobile ? undefined : (isColumn ? undefined : 180),
      flex: isMobile ? 1 : (isColumn ? '0 0 42%' : undefined),
      minHeight: isColumn && !isMobile ? 0 : undefined,
      borderRight: (isMobile || isColumn) ? 'none' : '1px solid var(--border-subtle)',
      borderBottom: (!isMobile && isColumn) ? '1px solid var(--border-subtle)' : 'none',
      display: 'flex', flexDirection: 'column',
      height: (isMobile || isColumn) ? undefined : '100%',
      background: 'var(--bg-primary)',
    }}>

      <MailboxToolbar label={label} scrolled={listScrolled}
        orderSummary={sortable ? listOrderLabel(listOrder, t) : ''}
        sorting={sortable ? <ListSortSettings accountId={selectedAccountId} folder={selectedFolder} /> : null}
        onMenu={isMobile ? () => setMobileSidebarOpen(true) : undefined}
        count={isMobile ? (headerUnread > 0 && !searchQuery.trim() ? headerUnread : null) : !searchQuery ? (filteredCount || (isSnoozedView && isUnified) ? messagesTotal : !headerCountKnown ? '—' : `${headerCountStale ? '~' : ''}${headerServerTotal}`) : null}
        syncing={syncing} onSync={handleSync} syncLabel={isMobile ? t('messageList.sync') : selectedAccountId ? t('messageList.syncAccount') : t('messageList.syncAll')}
        selectionMode={selectionMode} onSelection={() => selectionMode ? clearSelection() : setSelectionModeActive(true)}
        onSearch={isMobile ? () => setMobileSearchOpen(true) : undefined}
        search={isMobile && mobileSearchOpen ? (
          <form className="material-mobile-search" role="search" aria-label={t('messageList.search')}
            onSubmit={event => { event.preventDefault(); searchInputRef.current?.blur(); }}>
            <MaterialButton type="button" variant="icon" aria-label={t('common.back')} onClick={closeMobileSearch}><MaterialIcon name="arrow_back" /></MaterialButton>
            <MaterialInput ref={searchInputRef} type="search" enterKeyHint="search" autoComplete="off"
              aria-label={t('messageList.search')} placeholder={t('messageList.search')} value={searchQuery}
              onChange={event => setSearchQuery(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); closeMobileSearch(); }
              }} />
            {isSearching && <span className="material-search-progress" role="status" aria-live="polite">
              <MaterialProgress small aria-hidden="true" /><span className="sr-only">{t('messageList.searching')}</span>
            </span>}
            {searchQuery && <MaterialButton type="button" variant="icon" aria-label={t('messageList.clearSearch')}
              onClick={() => { setSearchQuery(''); searchInputRef.current?.focus(); }}><MaterialIcon name="close" /></MaterialButton>}
          </form>
        ) : null}
        unreadOnly={unreadOnly} onUnread={setUnreadOnly} pageSize={pageSize} onPageSize={setPageSize} layout={layout} onLayout={setLayout} />
      {!isMobile && (searchHost ? createPortal(desktopSearch, searchHost) : desktopSearch)}

      {!isMobile && searchQuery.trim() && displayMessages.length > 0 && (
        <div style={{
          display: 'flex', alignItems: 'center', flexShrink: 0,
          height: 34, boxSizing: 'border-box', padding: '0 14px',
          color: 'var(--text-tertiary)', fontSize: 'var(--md-sys-typescale-body-small-size)',
          borderBottom: '1px solid var(--border-subtle)',
        }}>
          {isSearching && (
            <div role="status" aria-live="polite" style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <MaterialProgress small aria-hidden="true" style={{ flexShrink: 0 }} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t('messageList.searching')}</span>
            </div>
          )}
        </div>
      )}

      {/* Category + GTD tabs — shown in INBOX when categorization and/or GTD is active */}
      {(categorizationActive || gtdActive) && selectedFolder === 'INBOX' && !searchQuery.trim() && (
        <div className="material-category-strip" style={{ display: 'flex', alignItems: 'center', minWidth: 0, flexShrink: 0, borderBottom: '1px solid var(--border-subtle)' }}>
          <div
            className="material-category-scroll"
            ref={catScrollRef}
            onScroll={updateCatScrollEdges}
            style={{
              display: 'flex', flex: 1, minWidth: 0, gap: 6, padding: '7px 10px',
              overflowX: 'auto', scrollbarWidth: 'none',
              background: 'var(--bg-secondary)',
            }}
          >
            {!isMobile && catScrollEdges.left && (
              <MaterialButton type="button" variant="icon" className="material-category-arrow material-category-previous" aria-label={t('messageList.categoryScrollPrevious')}
                onClick={() => { catScrollRef.current?.scrollBy({ left: -120, behavior: scrollBehavior() }); }}
              >
                <MaterialIcon name="chevron_left" />
              </MaterialButton>
            )}
            {categorizationActive && ['primary', 'newsletter', 'promotion', 'automated', 'social'].map(cat => {
              const unread = categoryCounts[cat] || 0;
              const total = categoryTotals[cat] || 0;
              const isActive = activeCategory === cat && !activeGtdTab;
              const countTitle = t('messageList.categoryCountTitle', { total, unread });
              const totalsKnown = Object.keys(categoryTotals).length > 0;
              return (
                <MaterialButton variant="text" selected={isActive} aria-pressed={isActive}
                  key={cat}
                  onClick={() => { setActiveGtdTab(null); setActiveCategory(cat); }}
                  title={countTitle}
                  aria-label={`${t(`messageList.categories.${cat}`)}, ${countTitle}`}
                  style={{
                    padding: '3px 11px', flexShrink: 0,
                    borderRadius: 100,
                    border: `1px solid ${isActive ? 'var(--accent)' : 'var(--border)'}`,
                    background: 'none',
                    color: isActive ? 'var(--accent)' : 'var(--text-secondary)',
                    cursor: 'pointer', fontSize: 'var(--md-sys-typescale-body-small-size)', fontWeight: isActive ? 500 : 400,
                    whiteSpace: 'nowrap',
                    transition: 'color 0.15s, border-color 0.15s',
                    display: 'flex', alignItems: 'center', gap: 5,
                  }}
                >
                  {t(`messageList.categories.${cat}`)}
                  {/* How many it holds, read or not (#597); unread is the filled badge after it. */}
                  {totalsKnown && (
                    <span aria-hidden="true" style={{ fontSize: 10, color: 'var(--text-tertiary)', fontVariantNumeric: 'tabular-nums' }}>
                      {total > 9999 ? '9999+' : total}
                    </span>
                  )}
                  {unread > 0 && (
                    <span style={{
                      fontSize: 'var(--md-sys-typescale-body-small-size)', fontWeight: 600, lineHeight: 1,
                      padding: '1px 5px', borderRadius: 100,
                      background: isActive ? 'var(--accent)' : 'var(--text-tertiary)',
                      color: 'var(--bg-primary)',
                      minWidth: 16, textAlign: 'center',
                    }}>
                      {unread > 99 ? '99+' : unread}
                    </span>
                  )}
                </MaterialButton>
              );
            })}
            {/* GTD pills — Inbox | Todo | Waiting | Reference | Someday. Inbox is the
                whole-inbox default (activeGtdTab === null, no GTD tab selected); the
                rest switch the list to that state's section (from the shared sections
                store, not ?category=). Waiting merges watch+delegated. This order
                matches GTD_DISPLAY_SECTION_ORDER (todo → waiting → reference → someday) after
                the leading Inbox pill; the two arrays stay independent (do not fold
                into one constant). */}
            {gtdActive && (
              <MaterialButton variant="text"
                key="gtd-inbox"
                onClick={() => setActiveGtdTab(null)}
                style={{
                  padding: '3px 11px', flexShrink: 0, borderRadius: 100,
                  border: `1px solid ${activeGtdTab === null ? 'var(--accent)' : 'var(--border)'}`,
                  background: 'none',
                  color: activeGtdTab === null ? 'var(--accent)' : 'var(--text-secondary)',
                  cursor: 'pointer', fontSize: 'var(--md-sys-typescale-body-small-size)', fontWeight: activeGtdTab === null ? 600 : 400,
                  whiteSpace: 'nowrap', transition: 'color 0.15s, border-color 0.15s',
                  display: 'flex', alignItems: 'center', gap: 5,
                }}
              >
                {t('gtd.inbox')}
                {headerUnread > 0 && (
                  <span style={{
                    fontSize: 'var(--md-sys-typescale-body-small-size)', fontWeight: 600, lineHeight: 1,
                    padding: '1px 5px', borderRadius: 100,
                    background: activeGtdTab === null ? 'var(--accent)' : 'var(--text-tertiary)',
                    color: 'var(--bg-primary)',
                    minWidth: 16, textAlign: 'center',
                  }}>
                    {headerUnread > 99 ? '99+' : headerUnread}
                  </span>
                )}
              </MaterialButton>
            )}
            {gtdActive && [
              { key: 'todo', label: t('gtd.state.todo') },
              { key: 'waiting', label: t('gtd.waiting') },
              { key: 'reference', label: t('gtd.state.reference') },
              { key: 'someday', label: t('gtd.state.someday') },
            ].map(({ key, label }) => {
              const isActive = activeGtdTab === key;
              const color = GTD_COLORS[key === 'waiting' ? 'watch' : key];
              const chipBg = GTD_CHIP_BG[key === 'waiting' ? 'watch' : key];
              const badge = sectionBadge(gtdTabUnread[key]);
              return (
                <MaterialButton selected={isActive} aria-pressed={Boolean(isActive)} variant="chip"
                  key={`gtd-${key}`}
                  onClick={() => setActiveGtdTab(isActive ? null : key)}
                  style={{
                    padding: '3px 11px', flexShrink: 0, borderRadius: 100,
                    border: `1px solid ${isActive ? color : 'var(--border)'}`,
                    background: isActive ? chipBg : 'none',
                    color: isActive ? color : 'var(--text-secondary)',
                    cursor: 'pointer', fontSize: 'var(--md-sys-typescale-body-small-size)', fontWeight: isActive ? 600 : 400,
                    whiteSpace: 'nowrap', transition: 'color 0.15s, border-color 0.15s',
                    display: 'flex', alignItems: 'center', gap: 5,
                  }}
                >
                  {label}
                  {badge && (
                    <span style={{
                      fontSize: 'var(--md-sys-typescale-body-small-size)', fontWeight: 600, lineHeight: 1,
                      padding: '1px 5px', borderRadius: 100,
                      background: isActive ? color : 'var(--text-tertiary)',
                      color: 'var(--bg-primary)', minWidth: 16, textAlign: 'center',
                    }}>
                      {badge}
                    </span>
                  )}
                </MaterialButton>
              );
            })}
            {!isMobile && catScrollEdges.right && (
              <MaterialButton type="button" variant="icon" className="material-category-arrow material-category-next" aria-label={t('messageList.categoryScrollNext')}
                onClick={() => { catScrollRef.current?.scrollBy({ left: 120, behavior: scrollBehavior() }); }}
              >
                <MaterialIcon name="chevron_right" />
              </MaterialButton>
            )}
          </div>
        </div>
      )}

      {searchQuery.trim() && searchFolder && !queryNamesSearchFolder(searchQuery) && (
        <div className="material-search-scope">
          <span>{t('messageList.searchScopeNote', { folder: searchScopeLabel })}</span>
          {offerAllFolders && <MaterialButton type="button" variant="text" onClick={() => setSearchAllFolders(true)}>{t('sidebar.searchAllFolders')}</MaterialButton>}
        </div>
      )}

      {/* Message list */}
      <div className="material-list-body">
      <div className="material-list-viewport" style={{ flex: 1, minHeight: 0, overflow: 'hidden', position: 'relative' }}>
        <div
          ref={listRef}
          onScroll={(e) => { hoverPrefetch.onScroll(); handleScroll(e); }}
          onKeyDown={handleListKeyDown}
          onPointerMove={hoverPrefetch.onPointerMove}
          onPointerLeave={hoverPrefetch.onPointerLeave}
          tabIndex={0} className="md-message-list-scroll" role="region" aria-label={label}
          style={{ height: '100%', overflowY: 'auto', overflowX: 'hidden', overscrollBehavior: 'contain', boxSizing: 'border-box', paddingBottom: isMobile ? 'var(--material-list-floating-space, 160px)' : 80 }}
        >
          {showGtdTab ? <GtdTabList /> : (<>
          {/* Pull-to-refresh indicator */}
          {isMobile && (
            <div style={{
              height: pullDistance,
              display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end',
              paddingBottom: pullDistance > 8 ? 8 : 0,
              overflow: 'hidden',
              transition: pullDistance === 0 ? 'height 0.25s ease' : 'none',
              pointerEvents: 'none',
              gap: 4,
            }}>
              <div style={{
                opacity: Math.min(pullDistance / 32, 1),
                transform: syncing ? 'none' : `rotate(${pullDistance >= 64 ? 180 : 0}deg)`,
                transition: 'transform 0.2s ease',
                color: 'var(--accent)',
                display: 'flex',
              }}>
                {syncing ? (
                  <MaterialProgress small />
                ) : (
                  <MaterialIcon name="expand_more" />
                )}
              </div>
              {pullDistance > 20 && !syncing && (
                <div style={{
                  fontSize: 'var(--md-sys-typescale-body-small-size)', color: 'var(--accent)', fontWeight: 500,
                  opacity: Math.min((pullDistance - 20) / 20, 1),
                  transition: 'opacity 0.1s',
                }}>
                  {pullDistance >= 64 ? t('messageList.releaseToSync') : t('messageList.pullToSync')}
                </div>
              )}
            </div>
          )}
        {/* ── Folder search results ─────────────────────────── */}
        {folderSearchResults.length > 0 && (
          <div style={{ borderBottom: '1px solid var(--border)' }}>
            <div style={{
              padding: '8px 14px 4px',
              fontSize: 'var(--md-sys-typescale-body-small-size)', fontWeight: 600, letterSpacing: '0.05em',
              color: 'var(--text-tertiary)', textTransform: 'uppercase',
            }}>
              {t('messageList.foldersHeading')}
            </div>
            {folderSearchResults.map(folder => {
              const isFav = favoriteFolders.some(f => f.accountId === folder.accountId && f.path === folder.path);
              return (
                <div data-md-state=""
                  key={`${folder.accountId}/${folder.path}`}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 8,
                    padding: '7px 14px', cursor: 'pointer',
                    borderBottom: '1px solid var(--border-subtle)',
                  }}
                  onClick={() => {
                    setSelectedAccount(folder.accountId, folder.path);
                    setSearchQuery('');
                    setMobileSidebarOpen(false);
                  }}
                  
                  
                >
                  <MaterialIcon name="folder" />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 'var(--md-sys-typescale-body-medium-size)', color: 'var(--text-primary)', fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {folderDisplayName(folder, t)}
                    </div>
                    {folder.accountName && (
                      <div style={{ fontSize: 'var(--md-sys-typescale-body-small-size)', color: 'var(--text-tertiary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {folder.accountName}
                      </div>
                    )}
                  </div>
                  <MaterialButton variant="icon"
                    title={isFav ? t('sidebar.folderMenu.unfavorite') : t('sidebar.folderMenu.favorite')}
                    aria-pressed={isFav}
                    onClick={e => {
                      e.stopPropagation();
                      if (isFav) {
                        removeFavoriteFolder(folder.accountId, folder.path);
                      } else {
                        addFavoriteFolder({ accountId: folder.accountId, path: folder.path, name: folder.name || folder.path });
                      }
                    }}
                    style={{
                      background: 'none', border: 'none', cursor: 'pointer', flexShrink: 0,
                      padding: '2px 4px', color: isFav ? 'var(--md-sys-color-primary)' : 'var(--text-tertiary)',
                      display: 'flex', alignItems: 'center',
                    }}
                  >
                    <StarIcon filled={isFav} />
                  </MaterialButton>
                </div>
              );
            })}
          </div>
        )}

        {loadingMessages && displayMessages.length === 0 && (
          <div>
            {Array.from({ length: 7 }).map((_, i) => (
              <div key={i} style={{
                display: 'flex', alignItems: 'center', gap: 12,
                padding: '12px 14px', borderBottom: '1px solid var(--border-subtle)',
                opacity: 1 - i * 0.1,
              }}>
                <div className="skeleton-line" style={{ width: 36, height: 36, borderRadius: '50%', flexShrink: 0 }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="skeleton-line" style={{ height: 12, width: `${55 + (i % 3) * 15}%`, marginBottom: 8 }} />
                  <div className="skeleton-line" style={{ height: 11, width: `${70 + (i % 2) * 20}%` }} />
                </div>
                <div className="skeleton-line" style={{ width: 36, height: 11, flexShrink: 0, borderRadius: 'var(--md-sys-shape-corner-extra-small)' }} />
              </div>
            ))}
          </div>
        )}

        {!loadingMessages && displayMessages.length === 0 && (
          <EmptyState
            folderSyncing={folderSyncing}
            searchQuery={searchQuery}
            searching={isSearching}
            searchError={searchError}
            unreadOnly={unreadOnly}
            selectedFolder={selectedFolder}
            accounts={accounts}
            category={filteredCount && !unreadOnly && !searchQuery.trim() ? activeCategory : null}
            otherCategoriesHaveMail={Object.entries(categoryTotals).some(([cat, n]) => cat !== activeCategory && n > 0)}
            onClearSearch={() => { setSearchQuery(''); }}
            onRetrySearch={() => setSearchReloadToken(token => token + 1)}
            onShowAll={() => setUnreadOnly(false)}
            onCompose={() => openCompose({})}
          />
        )}

        {/* ── Bulk-action toolbar ───────────────────────────── */}
        {selectionMode && (
          <div className="material-bulk-toolbar" role="group" aria-label={t('messageList.selectMessages')} style={{
            position: 'sticky', top: 0, zIndex: 10,
            display: 'flex', alignItems: 'center', gap: 0,
            padding: '0 8px',
            background: 'var(--bg-elevated)',
            borderBottom: '1px solid var(--border)',
            boxShadow: '0 2px 8px rgba(0,0,0,0.18)',
          }}>
            <div className="material-bulk-summary">
            {/* Select-all checkbox */}
            <MaterialInput
              type="checkbox"
              checked={allSelected}
              onChange={e => {
                if (e.target.checked) selectAll(displayMessages);
                else {
                  setSelectedIds(new Set());
                  setSelectionModeActive(true);
                  lastSelectIdxRef.current = -1;
                }
              }}
              title={allSelected ? t('messageList.deselectAll') : t('messageList.selectAll')}
              aria-label={allSelected ? t('messageList.deselectAll') : t('messageList.selectAll')}
              style={{ cursor: 'pointer', accentColor: 'var(--accent)', flexShrink: 0 }}
            />
            <span className="material-bulk-count" role="status" style={{ fontSize: 'var(--md-sys-typescale-body-small-size)', color: 'var(--text-secondary)', userSelect: 'none' }}>
              {t('messageList.selectedCount', { count: selectedCount })}
            </span>
            <MaterialButton variant="icon" onClick={clearSelection} title={t('messageList.clearSelection')}>
              <MaterialIcon name="close" />
            </MaterialButton>
            </div>

            <div className="material-bulk-actions">

            {/* Mark read / unread button */}
            <BulkBtn
              title={bulkMarkAsRead ? t('messageList.markReadSelected') : t('messageList.markUnreadSelected')}
              onClick={() => handleBulkMarkRead([...selectedIds], selectedMsgs)}
              disabled={selectedCount === 0}
            >
              {bulkMarkAsRead ? (
                <MaterialIcon name="drafts" />
              ) : (
                <MaterialIcon name="mark_email_unread" />
              )}
            </BulkBtn>

            {/* Star / unstar button (#434) */}
            <BulkBtn
              title={bulkMarkAsStarred ? t('messageList.starSelected') : t('messageList.unstarSelected')}
              pressed={!bulkMarkAsStarred}
              onClick={() => handleBulkStar([...selectedIds], selectedMsgs)}
              disabled={selectedCount === 0}
            >
              <StarIcon filled={!bulkMarkAsStarred} />
            </BulkBtn>

            {/* Archive button */}
            <BulkBtn
              title={t('messageList.archiveSelected')}
              onClick={() => handleBulkArchive([...selectedIds], selectedMsgs)}
              disabled={selectedCount === 0}
            >
              <MaterialIcon name="archive" />
            </BulkBtn>

            {/* Delete button */}
            <BulkBtn
              title={t('messageList.deleteSelected')}
              onClick={() => handleBulkDelete([...selectedIds], selectedMsgs)}
              disabled={selectedCount === 0}
              danger
            >
              <MaterialIcon name="delete" />
            </BulkBtn>

            <div ref={bulkMoreRef}>
              <BulkBtn title={t('message.more')} disabled={!selectedMsgs.length} expanded={showBulkMore} onClick={() => setShowBulkMore(open => !open)}>
                <MaterialIcon name="more_horiz" />
              </BulkBtn>
              {showBulkMore && <BulkSpamMenu anchorRef={bulkMoreRef} action={bulkSpam} onClose={() => setShowBulkMore(false)} onAction={handleBulkSpam} t={t} />}
            </div>

            {/* Move button + folder picker */}
            <div style={{ position: 'relative' }} ref={folderPickerRef}>
              <BulkBtn
                title={canMove ? t('messageList.moveToFolder') : t('messageList.moveToFolderDisabled')}
                onClick={() => handleOpenFolderPicker(selectedMsgs)}
                disabled={!canMove}
              >
                <MaterialIcon name="folder" />
              </BulkBtn>

              {showFolderPicker && !isMobile && (<>
                <div onClick={() => setShowFolderPicker(false)} aria-hidden style={{ position: 'fixed', inset: 0, zIndex: 999 }} />
                <div ref={pickerMenuRef} onKeyDown={e => pickerKeyDown(e, pickerMenuRef.current, { onType: ch => setPickerSearch(q => q + ch) })} style={{
                  position: 'fixed',
                  left: descale(pickerPos?.x ?? 0, uiScale), top: descale(pickerPos?.y ?? 0, uiScale),
                  visibility: pickerPos ? 'visible' : 'hidden',
                  background: 'var(--bg-elevated)',
                  border: '1px solid var(--border)',
                  borderRadius: 'var(--md-sys-shape-corner-small)',
                  boxShadow: 'var(--shadow-popover)',
                  minWidth: 200, maxWidth: 320,
                  zIndex: 1000,
                }}>
                  {pickerLoading ? (
                    <div style={{ padding: '20px 16px', textAlign: 'center', color: 'var(--text-tertiary)', fontSize: 'var(--md-sys-typescale-body-small-size)' }}>
                      {t('common.loading')}
                    </div>
                  ) : pickerFolders.length === 0 && bulkMoveSections.length === 0 ? (
                    <div style={{ padding: '20px 16px', textAlign: 'center', color: 'var(--text-tertiary)', fontSize: 'var(--md-sys-typescale-body-small-size)' }}>
                      {t('contextMenu.folders.empty')}
                    </div>
                  ) : (
                    <>
                      {pickerFolders.length > 0 && <div style={{ padding: '6px 8px', borderBottom: '1px solid var(--border-subtle)' }}>
                        <MaterialInput
                          autoFocus
                          value={pickerSearch}
                          onChange={e => setPickerSearch(e.target.value)}
                          placeholder={t('contextMenu.folders.search')}
                          style={{
                            width: '100%', boxSizing: 'border-box',
                            padding: '5px 8px', fontSize: 'var(--md-sys-typescale-body-small-size)',
                            background: 'var(--bg-tertiary)', border: '1px solid var(--border)',
                            borderRadius: 'var(--md-sys-shape-corner-small)', color: 'var(--text-primary)',
                            outline: 'none',
                          }}
                        />
                      </div>}
                      <div style={{ maxHeight: 285, overflowY: 'auto' }}>
                      {(() => {
                        const q = pickerSearch.trim();
                        const heading = label => (
                          <div style={{ padding: '8px 12px 4px', fontSize: 'var(--md-sys-typescale-body-small-size)', fontWeight: 600, color: 'var(--text-tertiary)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                            {label}
                          </div>
                        );
                        const divider = <div style={{ height: 1, background: 'var(--border-subtle)', margin: '3px 0' }} />;
                        const item = row => {
                          const isAction = row.kind === 'action';
                          const f = row.folder;
                          return (
                            <MaterialButton variant="text"
                              key={isAction ? `action-${row.item.key}` : f.path}
                              data-picker-row={isAction ? 'action' : 'folder'}
                              tabIndex={-1}
                              onClick={isAction
                                ? () => runMovePickerAction(row.item, closeBulkPickerAfterAction)
                                : () => handleBulkMove([...selectedIds], selectedMsgs, f.path)}
                              style={{
                                display: 'flex', alignItems: 'center', gap: 8,
                                width: '100%', padding: '8px 12px',
                                background: 'none', border: 'none',
                                color: 'var(--text-primary)', fontSize: 'var(--md-sys-typescale-body-medium-size)',
                                cursor: 'pointer', textAlign: 'left',
                                transition: 'background 0.1s',
                              }}
                              
                              
                            >
                              <span style={{ color: 'var(--text-tertiary)', flexShrink: 0 }}>
                                {isAction ? row.item.renderIcon(13) : <FolderIcon specialUse={f.special_use} />}
                              </span>
                              {isAction ? <FolderPathLabel label={row.item.label} /> : <FolderPathLabel folder={f} label={f.favoriteLabel} />}
                            </MaterialButton>
                          );
                        };
                        return (
                          <>
                            {bulkMoveSections.map((section, i) => {
                              const sectionLabel = section.key === 'all'
                                ? (q ? null : t('messageList.moveToFolder'))
                                : movePickerSectionHeading(section, t);
                              return (
                                <Fragment key={section.key}>
                                  {sectionLabel && heading(sectionLabel)}
                                  {section.rows.map(item)}
                                  {(i < bulkMoveSections.length - 1 || bulkMoveFoldersEmpty) && divider}
                                </Fragment>
                              );
                            })}
                            {bulkMoveFoldersEmpty && (
                              <div style={{ padding: '12px 12px', textAlign: 'center', color: 'var(--text-tertiary)', fontSize: 'var(--md-sys-typescale-body-small-size)' }}>
                                {t('contextMenu.folders.empty')}
                              </div>
                            )}
                          </>
                        );
                      })()}
                      </div>
                    </>
                  )}
                </div>
              </>)}
              {/* Mobile folder picker — bottom sheet */}
              {showFolderPicker && isMobile && (
                <>
                  <div data-modal-scrim=""
                    onClick={() => setShowFolderPicker(false)}
                    style={{
                      position: 'fixed', inset: 0, zIndex: 3000,
                      background: 'var(--overlay-scrim)',
                      backdropFilter: 'blur(4px)', WebkitBackdropFilter: 'blur(4px)',
                    }}
                  />
                  <MaterialDialog sheet aria-label={t('messageList.moveToFolder')} onClose={() => setShowFolderPicker(false)} style={{
                    position: 'fixed', left: 0, right: 0, bottom: 0,
                    zIndex: 3001,
                    background: 'var(--bg-secondary)',
                    borderRadius: '16px 16px 0 0',
                    boxShadow: '0 -4px 32px rgba(0,0,0,0.4), 0 0 0 1px rgba(255,255,255,0.04)',
                    paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 8px)',
                    animation: 'sheet-enter var(--md-sys-motion-default-spatial)',
                  }}>
                    {/* Drag handle */}
                    <div style={{ display: 'flex', justifyContent: 'center', padding: '12px 0 4px' }}>
                      <div style={{ width: 36, height: 4, borderRadius: 'var(--md-sys-shape-corner-extra-small)', background: 'var(--border)' }} />
                    </div>
                    {/* Title */}
                    <div style={{ padding: '4px 20px 12px', fontSize: 'var(--md-sys-typescale-body-large-size)', fontWeight: 600, color: 'var(--text-primary)' }}>
                      {t('messageList.moveToFolder')}
                    </div>
                    <div style={{ padding: '0 20px 12px' }}>
                      <MaterialInput
                        value={pickerSearch}
                        onChange={e => setPickerSearch(e.target.value)}
                        placeholder={t('contextMenu.folders.search')}
                        style={{
                          width: '100%', boxSizing: 'border-box',
                          padding: '8px 12px', fontSize: 'var(--md-sys-typescale-body-medium-size)',
                          background: 'var(--bg-tertiary)', border: '1px solid var(--border)',
                          borderRadius: 'var(--md-sys-shape-corner-small)', color: 'var(--text-primary)',
                          outline: 'none',
                        }}
                      />
                    </div>
                    <div style={{ borderTop: '1px solid var(--border-subtle)', overflowY: 'auto', maxHeight: descaleCss('60vh') }}>
                      {pickerLoading ? (
                        <div style={{ padding: '24px', textAlign: 'center', color: 'var(--text-tertiary)', fontSize: 'var(--md-sys-typescale-body-medium-size)' }}>
                          {t('common.loading')}
                        </div>
                      ) : (() => {
                        const heading = label => (
                          <div style={{ padding: '12px 20px 6px', fontSize: 'var(--md-sys-typescale-body-small-size)', fontWeight: 600, color: 'var(--text-tertiary)', textTransform: 'uppercase', letterSpacing: '0.06em', borderBottom: '1px solid var(--border-subtle)' }}>
                            {label}
                          </div>
                        );
                        const item = row => {
                          const isAction = row.kind === 'action';
                          const f = row.folder;
                          return (
                            <MaterialButton variant="text"
                              key={isAction ? `action-${row.item.key}` : f.path}
                              onClick={isAction
                                ? () => runMovePickerAction(row.item, closeBulkPickerAfterAction)
                                : () => { handleBulkMove([...selectedIds], selectedMsgs, f.path); setShowFolderPicker(false); }}
                              style={{
                                display: 'flex', alignItems: 'center', gap: 14,
                                width: '100%', minHeight: 48,
                                padding: '0 20px',
                                background: 'none', border: 'none',
                                borderBottom: '1px solid var(--border-subtle)',
                                color: 'var(--text-primary)', fontSize: 'var(--md-sys-typescale-body-large-size)',
                                cursor: 'pointer', textAlign: 'left',
                              }}
                            >
                              <span style={{ color: 'var(--text-tertiary)', flexShrink: 0 }}>
                                {isAction ? row.item.renderIcon(13) : <FolderIcon specialUse={f.special_use} />}
                              </span>
                              {isAction ? <FolderPathLabel label={row.item.label} /> : <FolderPathLabel folder={f} label={f.favoriteLabel} />}
                            </MaterialButton>
                          );
                        };
                        return (
                          <>
                            {bulkMoveSections.map((section, i) => {
                              const sectionLabel = section.key === 'all'
                                ? (i > 0 ? t('messageList.foldersHeading') : null)
                                : movePickerSectionHeading(section, t);
                              return (
                                <Fragment key={section.key}>
                                  {sectionLabel && heading(sectionLabel)}
                                  {section.rows.map(item)}
                                </Fragment>
                              );
                            })}
                            {bulkMoveFoldersEmpty && (
                              <div style={{ padding: '24px', textAlign: 'center', color: 'var(--text-tertiary)', fontSize: 'var(--md-sys-typescale-body-medium-size)' }}>
                                {t('contextMenu.folders.empty')}
                              </div>
                            )}
                          </>
                        );
                      })()}
                    </div>
                  </MaterialDialog>
                </>
              )}
            </div>

            </div>
          </div>
        )}

        {listThreaded ? (
          displayMessages.map(message => {
            const tid = listRowKey(message, true);
            const swipeLeftAction = swipeActions?.left || 'archive';
            const swipeRightAction = swipeActions?.right || 'markRead';
            return (
              <ThreadRow
                key={tid}
                message={message}
                isExpanded={expandedThreadId === tid}
                threadMsgs={threadMessages[tid] || null}
                isLoadingThread={loadingThread === tid}
                selectedMessageId={selectedMessageId}
                selectedMid={selectedMid}
                selectedAcct={selectedAcct}
                lastViewedMessageId={lastViewedMessageId}
                showAccount={false} /* No per-account dot on unified rows: it added noise beside the unread indicator; the account is visible in the message pane header. */
                isNarrow={isNarrow}
                onThreadClick={() => handleThreadClick(message)}
                onThreadToggle={() => handleThreadToggle(message)}
                onAvatarClick={!isMobile ? handleAvatarClick : undefined}
                showMobileAvatars={showMobileAvatars}
                showMessagePreviews={showMessagePreviews}
                onSelect={handleSelect}
                onOpenWindow={!isMobile ? handleOpenInWindow : undefined}
                onMarkRead={handleThreadMarkRead}
                onStar={handleStar}
                onStarMessage={handleStarThreadMessage}
                onDelete={handleDelete}
                hoverQuickActions={hoverQuickActions}
                hoverActionSet={hoverActionSet}
                onArchive={handleHoverArchive}
                onSnooze={handleHoverSnooze}
                onContextMenu={(e, msg) => {
                  e.preventDefault();
                  setContextMenu({ x: e.clientX, y: e.clientY, message: msg });
                }}
                onMove={handleRowMove}
                onDragStart={handleRowDragStart}
                isMobile={isMobile}
                touchRows={touchRows}
                swipeLeftAction={swipeLeftAction}
                swipeRightAction={swipeRightAction}
                onSwipeLeft={selectionMode || swipeLeftAction === 'disabled' ? undefined : (msg) => runSwipeAction(swipeLeftAction, msg)}
                onSwipeRight={selectionMode || swipeRightAction === 'disabled' ? undefined : (msg) => runSwipeAction(swipeRightAction, msg)}
                isChecked={selectedIds.has(message.id)}
                selectionMode={selectionMode}
                onToggleSelect={handleRowToggleSelect}
                onRangeSelect={handleRangeSelect}
                onModifierSelect={handleModifierSelect}
                onLongPress={(id) => { setSelectionModeActive(true); toggleSelect(id); }}
                onExitSelection={selectionMode ? clearSelection : undefined}
                onExplainSpam={(msg) => setSpamExplainMessageId(msg.id)}
              />
            );
          })
        ) : (
          displayMessages.map(message => {
            const swipeLeftAction = swipeActions?.left || 'archive';
            const swipeRightAction = swipeActions?.right || 'markRead';
            return (
              <MessageRow
                key={listRowKey(message, false)}
                message={message}
                selected={isSelectedRow(message, selectedMessageId, selectedMid, selectedAcct)}
                lastViewed={lastViewedMessageId === message.id && selectedMessageId !== message.id}
                isChecked={selectedIds.has(message.id)}
                selectionMode={selectionMode}
                showAccount={false} /* No per-account dot on unified rows: it added noise beside the unread indicator; the account is visible in the message pane header. */
                isNarrow={isNarrow}
                onSelect={handleSelect}
                onOpenWindow={!isMobile ? handleOpenInWindow : undefined}
                onToggleSelect={handleRowToggleSelect}
                onRangeSelect={handleRangeSelect}
                onModifierSelect={handleModifierSelect}
                onAvatarClick={!isMobile ? handleAvatarClick : undefined}
                showMobileAvatars={showMobileAvatars}
                showMessagePreviews={showMessagePreviews}
                onMarkRead={handleMarkRead}
                onStar={handleStar}
                onDelete={handleDelete}
                hoverQuickActions={hoverQuickActions}
                hoverActionSet={hoverActionSet}
                onArchive={handleHoverArchive}
                onSnooze={handleHoverSnooze}
                onContextMenu={(e, msg) => {
                  e.preventDefault();
                  setContextMenu({ x: e.clientX, y: e.clientY, message: msg });
                }}
                onMove={handleRowMove}
                onDragStart={handleRowDragStart}
                isMobile={isMobile}
                touchRows={touchRows}
                swipeLeftAction={swipeLeftAction}
                swipeRightAction={swipeRightAction}
                onSwipeLeft={selectionMode || swipeLeftAction === 'disabled' ? undefined : (msg) => runSwipeAction(swipeLeftAction, msg)}
                onSwipeRight={selectionMode || swipeRightAction === 'disabled' ? undefined : (msg) => runSwipeAction(swipeRightAction, msg)}
                onLongPress={(id) => { setSelectionModeActive(true); toggleSelect(id); }}
                onExitSelection={selectionMode ? clearSelection : undefined}
                onExplainSpam={(msg) => setSpamExplainMessageId(msg.id)}
              />
            );
          })
        )}

        {contextMenu && (
          <ContextMenu
            x={contextMenu.x}
            y={contextMenu.y}
            message={contextMenu.message}
            defaultMoveView={contextMenu.defaultMoveView}
            defaultSnoozeView={contextMenu.defaultSnoozeView}
            onClose={() => setContextMenu(null)}
            onAction={(action, data) => handleContextAction(action, contextMenu.message, data)}
          />
        )}

        {spamExplainMessageId && (
          <SpamExplainModal
            messageId={spamExplainMessageId}
            onClose={() => setSpamExplainMessageId(null)}
          />
        )}

        {/* Infinite scroll footer */}
        {scrollMode === 'infinite' && (<>
          {/* Search mode: load more search results */}
          {searchQuery.trim() ? (!isSearching && <>
            {searchLoadingMore && (
              <div style={{ padding: '16px', textAlign: 'center', color: 'var(--text-tertiary)', fontSize: 'var(--md-sys-typescale-body-small-size)' }}>
                <MaterialProgress small style={{ margin: '0 auto 6px', display: 'inline-block' }} />
                <div>{t('common.loading')}</div>
              </div>
            )}
            {!searchLoadingMore && searchHasMore && displayMessages.length > 0 && (
              <div style={{ padding: '12px 16px', textAlign: 'center' }}>
                <MaterialButton variant="outlined"
                  onClick={loadMoreSearch}
                  style={{
                    padding: '7px 20px', background: 'transparent',
                    border: '1px solid var(--border)', borderRadius: 'var(--md-sys-shape-corner-small)',
                    color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 'var(--md-sys-typescale-body-small-size)',
                    transition: 'all 0.1s',
                  }}
                  
                  
                >
                  {t('messageList.loadMore')}
                </MaterialButton>
              </div>
            )}
            {!searchLoadingMore && !searchHasMore && displayMessages.length > 0 && (
              <div style={{ padding: '16px', textAlign: 'center', color: 'var(--text-tertiary)', fontSize: 'var(--md-sys-typescale-body-small-size)' }}>
                {t('messageList.noMoreMessages')}
              </div>
            )}
          </>) : (<>
            {/* Regular message list: load more normal messages */}
            {loadingMessages && displayMessages.length > 0 && (
              <div style={{ padding: '16px', textAlign: 'center', color: 'var(--text-tertiary)', fontSize: 'var(--md-sys-typescale-body-small-size)' }}>
                <MaterialProgress small style={{ margin: '0 auto 6px', display: 'inline-block' }} />
                <div>{t('common.loading')}</div>
              </div>
            )}
            {!loadingMessages && hasMoreMessages && displayMessages.length > 0 && (
              <div style={{ padding: '12px 16px', textAlign: 'center' }}>
                <MaterialButton variant="outlined"
                  onClick={loadMore}
                  style={{
                    padding: '7px 20px', background: 'transparent',
                    border: '1px solid var(--border)', borderRadius: 'var(--md-sys-shape-corner-small)',
                    color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 'var(--md-sys-typescale-body-small-size)',
                    transition: 'all 0.1s',
                  }}
                  
                  
                >
                  {t('messageList.loadMore')}
                </MaterialButton>
              </div>
            )}
            {!loadingMessages && !hasMoreMessages && displayMessages.length > 0 && (
              <div style={{ padding: '16px', textAlign: 'center', color: 'var(--text-tertiary)', fontSize: 'var(--md-sys-typescale-body-small-size)' }}>
                {t('messageList.noMoreMessages')}
              </div>
            )}
          </>)}
        </>)}

        </>)}
        </div>

        {/* Scroll-to-top button — desktop only (mobile handled in FAB container below) */}
        {!isMobile && showScrollTop && (
          <MaterialButton variant="icon" className="material-scroll-top"
            onClick={() => { if (listRef.current) listRef.current.scrollTo({ top: 0, behavior: scrollBehavior() }); }}
            title={t('messageList.backToTop')}
            style={{
              position: 'absolute', bottom: 20, right: 16, zIndex: 20,
              width: 36, height: 36, borderRadius: '50%',
              background: 'var(--bg-elevated)', border: '1px solid var(--border)',
              color: 'var(--text-secondary)', cursor: 'pointer',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              boxShadow: 'var(--shadow-soft)',
              transition: 'color 0.15s, border-color 0.15s',
              animation: 'fade-in 0.15s ease',
            }}
            
            
          >
            <MaterialIcon name="expand_less" />
          </MaterialButton>
        )}
      {/* Mobile FAB cluster — compose always present, scroll-to-top stacks above it */}
      {isMobile && (
        <div className="material-list-fabs" style={{
          position: 'absolute',
          bottom: 20,
          right: 20,
          zIndex: 200,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 12,
          pointerEvents: 'none',
        }}>
          {showScrollTop && (
            <MaterialButton variant="icon" className="material-scroll-top"
              onClick={() => { if (listRef.current) listRef.current.scrollTo({ top: 0, behavior: scrollBehavior() }); }}
              title={t('messageList.backToTop')}
              style={{
                pointerEvents: 'auto',
                width: 44, height: 44, borderRadius: '50%',
                background: 'var(--bg-elevated)', border: '1px solid var(--border)',
                color: 'var(--text-secondary)', cursor: 'pointer',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                boxShadow: 'var(--shadow-soft)',
                animation: 'fade-in 0.15s ease',
              }}
            >
              <MaterialIcon name="expand_less" />
            </MaterialButton>
          )}
          <MaterialButton
            onClick={() => openCompose({})}
            variant="fab" aria-label={t('messageList.composeAriaLabel')}
            style={{
              pointerEvents: 'auto',
              width: 44, height: 44, borderRadius: '50%',
              background: 'var(--accent)', border: 'none',
              boxShadow: 'var(--shadow-popover)', cursor: 'pointer',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              color: 'var(--accent-text)',
            }}
            
          >
            <MaterialIcon name="edit_square" />
          </MaterialButton>
        </div>
      )}
      </div>
        {/* Pagination footer */}
        {!showGtdTab && scrollMode === 'paginated' && !searchQuery.trim() && !loadingMessages && messagesTotal > 0 && (() => {
          const totalPages = Math.ceil(messagesTotal / pageSize) || 1;
          const btnStyle = (disabled) => ({
            padding: '5px 14px', fontSize: 12, borderRadius: 6, cursor: disabled ? 'default' : 'pointer',
            background: disabled ? 'transparent' : 'var(--bg-tertiary)',
            border: '1px solid var(--border)',
            color: disabled ? 'var(--text-tertiary)' : 'var(--text-secondary)',
            transition: 'all 0.1s',
          });
          return (
            <div className="material-pagination">
              <MaterialButton variant="text"
                onClick={() => loadPage(currentPage - 1)}
                disabled={currentPage <= 1}
                style={btnStyle(currentPage <= 1)}
                
                
              >← {t('messageList.prevPage')}</MaterialButton>
              <span style={{ fontSize: 'var(--md-sys-typescale-body-small-size)', color: 'var(--text-secondary)' }}>
                {t('messageList.pageOf', { current: currentPage, total: totalPages })}
              </span>
              <MaterialButton variant="text"
                onClick={() => loadPage(currentPage + 1)}
                disabled={currentPage >= totalPages}
                style={btnStyle(currentPage >= totalPages)}
                
                
              >{t('messageList.nextPage')} →</MaterialButton>
            </div>
          );
        })()}
      </div>

    </div>
  );
}


// Which list to ask the server for: an account's folder, or with no account All Inboxes, or the
// Snoozed view across every account (#269).
function scopeListParams(params, accountId, folder) {
  if (accountId) {
    params.accountId = accountId;
    params.folder = folder;
  } else if (folder === SNOOZED_FOLDER || isRoleView(folder)) {
    params.folder = folder;
  }
  return params;
}

// A row's time: when it arrived, or for snoozed mail when it comes back (#269).
function RowTime({ message }) {
  const { t } = useTranslation();
  if (!message.snooze_until) return formatDate(message.date);
  return (
    <span title={t('messageList.snoozedUntil', { when: formatDateTime(message.snooze_until) })}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <MaterialIcon name="schedule" />
      {formatSnoozeUntil(message.snooze_until)}
    </span>
  );
}

function RowAvatar({ message, checked, selectionMode, interactive, onClick }) {
  const { t } = useTranslation();
  return <div className="md-sender-avatar" data-checked={selectionMode && checked || undefined}
    style={{ background: senderColor(message.from_email || message.from_name) }}>
    <span className="md-avatar-face" aria-hidden="true">
      {(message.from_name || message.from_email || '?')[0].toUpperCase()}
      <SenderAvatarImage email={message.from_email} hasContactPhoto={message.has_contact_photo} />
    </span>
    {selectionMode ? <>
      {checked && <span className="md-avatar-check" aria-hidden="true"><MaterialIcon name="check" /></span>}
      <MaterialInput type="checkbox" className="md-avatar-selection" aria-label={t('messageList.selectMessages')}
        checked={checked} onChange={() => {}} onClick={onClick} />
    </> : interactive && <MaterialButton variant="icon" className="md-avatar-target"
      aria-label={t('messageList.selectMessages')} onClick={onClick} />}
  </div>;
}

function EmptyState({ folderSyncing, searchQuery, searching, searchError, unreadOnly, selectedFolder, accounts, category, otherCategoriesHaveMail, onClearSearch, onRetrySearch, onShowAll, onCompose }) {
  const { t } = useTranslation();

  // A search still waiting for its debounce or its response has no results yet, not none (#592).
  if (searchQuery && searching) {
    return (
      <div role="status" aria-live="polite" style={{ padding: '60px 40px', textAlign: 'center', color: 'var(--text-tertiary)' }}>
        <MaterialProgress small aria-hidden="true" style={{ margin: '0 auto 12px' }} />
        <div style={{ fontSize: 'var(--md-sys-typescale-body-medium-size)' }}>{t('messageList.searching')}</div>
      </div>
    );
  }

  if (folderSyncing) {
    return (
      <div style={{ padding: '60px 40px', textAlign: 'center', color: 'var(--text-tertiary)' }}>
        <MaterialProgress small style={{ margin: '0 auto 12px' }} />
        <div style={{ fontSize: 'var(--md-sys-typescale-body-medium-size)' }}>{t('common.loading')}</div>
      </div>
    );
  }

  if (searchQuery) {
    return (
      <div style={{ padding: '60px 24px', textAlign: 'center' }}>
        <div style={{
          width: 48, height: 48, borderRadius: 'var(--md-sys-shape-corner-large)', margin: '0 auto 16px',
          background: 'var(--bg-secondary)', display: 'flex', alignItems: 'center', justifyContent: 'center',
          color: 'var(--text-tertiary)',
        }}>
          <MaterialIcon name="search" />
        </div>
        <div style={{ fontSize: 'var(--md-sys-typescale-body-large-size)', fontWeight: 500, color: 'var(--text-primary)', marginBottom: 6 }}>
          {searchError ? t('messageList.searchFailed') : t('messageList.noSearchResults')}
        </div>
        <div style={{ fontSize: 'var(--md-sys-typescale-body-medium-size)', color: searchError ? 'var(--red)' : 'var(--text-tertiary)', marginBottom: 20 }}>
          {searchError || t('messageList.noSearchResultsDesc', { query: searchQuery })}
        </div>
        {searchError && (
          <MaterialButton variant="filled" onClick={onRetrySearch} style={{
            padding: '7px 18px', borderRadius: 'var(--md-sys-shape-corner-small)', border: 'none', marginRight: 8,
            background: 'var(--accent)', color: 'var(--accent-text)', cursor: 'pointer', fontSize: 'var(--md-sys-typescale-body-medium-size)',
          }}>{t('common.retry')}</MaterialButton>
        )}
        <MaterialButton variant="outlined" onClick={onClearSearch} style={{
          padding: '7px 18px', borderRadius: 'var(--md-sys-shape-corner-small)', border: '1px solid var(--border)',
          background: 'transparent', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 'var(--md-sys-typescale-body-medium-size)',
        }}>{t('messageList.clearSearch')}</MaterialButton>
      </div>
    );
  }

  if (unreadOnly) {
    return (
      <div style={{ padding: '60px 24px', textAlign: 'center' }}>
        <div style={{
          width: 48, height: 48, borderRadius: 'var(--md-sys-shape-corner-large)', margin: '0 auto 16px',
          background: 'var(--bg-secondary)', display: 'flex', alignItems: 'center', justifyContent: 'center',
          color: 'var(--accent)',
        }}>
          <MaterialIcon name="check" />
        </div>
        <div style={{ fontSize: 'var(--md-sys-typescale-body-large-size)', fontWeight: 500, color: 'var(--text-primary)', marginBottom: 6 }}>{t('messageList.emptyInbox')}</div>
        <div style={{ fontSize: 'var(--md-sys-typescale-body-medium-size)', color: 'var(--text-tertiary)', marginBottom: 20 }}>{t('messageList.emptyInboxDesc')}</div>
        <MaterialButton variant="outlined" onClick={onShowAll} style={{
          padding: '7px 18px', borderRadius: 'var(--md-sys-shape-corner-small)', border: '1px solid var(--border)',
          background: 'transparent', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 'var(--md-sys-typescale-body-medium-size)',
        }}>{t('messageList.showAll')}</MaterialButton>
      </div>
    );
  }

  if (!accounts.length) {
    return (
      <div style={{ padding: '60px 24px', textAlign: 'center' }}>
        <div style={{
          width: 48, height: 48, borderRadius: 'var(--md-sys-shape-corner-large)', margin: '0 auto 16px',
          background: 'var(--bg-secondary)', display: 'flex', alignItems: 'center', justifyContent: 'center',
          color: 'var(--text-tertiary)',
        }}>
          <MaterialIcon name="mail" />
        </div>
        <div style={{ fontSize: 'var(--md-sys-typescale-body-large-size)', fontWeight: 500, color: 'var(--text-primary)', marginBottom: 6 }}>{t('messageList.noAccounts')}</div>
        <div style={{ fontSize: 'var(--md-sys-typescale-body-medium-size)', color: 'var(--text-tertiary)' }}>{t('messageList.noAccountsDesc')}</div>
        <MaterialButton variant="filled" type="button" onClick={() => {
          const store = useStore.getState();
          store.setAccountsIntent({ action: 'add' });
          store.setAdminTab('accounts');
          store.setShowAdmin(true);
        }} style={{
          marginTop: 16, padding: '8px 16px', background: 'var(--accent)', border: 'none', borderRadius: 'var(--md-sys-shape-corner-small)',
          color: 'var(--accent-text)', fontSize: 'var(--md-sys-typescale-body-medium-size)', fontWeight: 500, cursor: 'pointer',
        }}>{t('admin.accounts.addButton')}</MaterialButton>
      </div>
    );
  }

  if (selectedFolder === SNOOZED_FOLDER) {
    return (
      <div style={{ padding: '60px 40px', textAlign: 'center', color: 'var(--text-tertiary)' }}>
        <MaterialIcon name="schedule" />
        <div style={{ fontSize: 'var(--md-sys-typescale-body-large-size)', fontWeight: 500, color: 'var(--text-primary)', marginBottom: 6 }}>{t('messageList.snoozedEmpty')}</div>
        <div style={{ fontSize: 'var(--md-sys-typescale-body-medium-size)' }}>{t('messageList.snoozedEmptyDesc')}</div>
      </div>
    );
  }
  // A category tab with nothing in it says so, not that the whole Inbox is empty (#597).
  if (category) {
    const name = t(`messageList.categories.${category}`);
    return (
      <div style={{ padding: '60px 24px', textAlign: 'center' }}>
        <div style={{ fontSize: 15, fontWeight: 500, color: 'var(--text-primary)', marginBottom: 6 }}>
          {t('messageList.emptyCategory', { category: name })}
        </div>
        <div style={{ fontSize: 13, color: 'var(--text-tertiary)' }}>
          {otherCategoriesHaveMail ? t('messageList.emptyCategoryOthers') : t('messageList.emptyCategoryNone')}
        </div>
      </div>
    );
  }
  const isInbox = !selectedFolder || selectedFolder === 'INBOX';
  return (
    <div style={{ padding: '60px 24px', textAlign: 'center' }}>
      <div style={{
        width: 48, height: 48, borderRadius: 'var(--md-sys-shape-corner-large)', margin: '0 auto 16px',
        background: 'var(--bg-secondary)', display: 'flex', alignItems: 'center', justifyContent: 'center',
        color: 'var(--text-tertiary)',
      }}>
        {isInbox ? (
          <MaterialIcon name="inbox" />
        ) : (
          <MaterialIcon name="folder" />
        )}
      </div>
      <div style={{ fontSize: 'var(--md-sys-typescale-body-large-size)', fontWeight: 500, color: 'var(--text-primary)', marginBottom: 6 }}>
        {isInbox ? t('messageList.emptyInbox') : t('messageList.emptyFolder')}
      </div>
      <div style={{ fontSize: 'var(--md-sys-typescale-body-medium-size)', color: 'var(--text-tertiary)', marginBottom: isInbox ? 20 : 0 }}>
        {isInbox ? t('messageList.emptyInboxDesc') : t('messageList.emptyFolderDesc')}
      </div>
      {isInbox && (
        <MaterialButton variant="filled" onClick={onCompose} style={{
          padding: '7px 18px', borderRadius: 'var(--md-sys-shape-corner-small)', border: 'none',
          background: 'var(--accent)', color: 'var(--accent-text)', cursor: 'pointer', fontSize: 'var(--md-sys-typescale-body-medium-size)', fontWeight: 500,
        }}>{t('sidebar.compose')}</MaterialButton>
      )}
    </div>
  );
}

function ThreadRow({ message, isExpanded, threadMsgs, isLoadingThread, selectedMessageId, selectedMid, selectedAcct, lastViewedMessageId, showAccount, isNarrow, onThreadClick, onThreadToggle, showMobileAvatars, showMessagePreviews, onSelect, onOpenWindow, onMarkRead, onStar, onStarMessage, onDelete, hoverQuickActions, hoverActionSet, onArchive, onSnooze, onContextMenu, onMove, onDragStart, isMobile, touchRows, swipeLeftAction, swipeRightAction, onSwipeLeft, onSwipeRight, isChecked, selectionMode, onToggleSelect, onRangeSelect, onModifierSelect, onAvatarClick, onLongPress, onExitSelection, onExplainSpam }) {
  const { t } = useTranslation();
  const [hovered, setHovered] = useState(false);
  const messageCount = message.message_count || 1;
  const unreadCount  = parseInt(message.unread_count) || 0;

  const { contentRef, swipeBgLeftRef, swipeBgRightRef, tappedRef } = useSwipeRow({
    isMobile: touchRows, message, onSwipeLeft, onSwipeRight, onLongPress, onGesture: onExitSelection,
    onTap: isMobile && !selectionMode ? onThreadClick : undefined,
  });

  const hasAvatar = !isNarrow && !isMobile;
  // Selection keeps the sender face and places a native checkbox over it.
  const showAvatar = hasAvatar || (isMobile && showMobileAvatars) || selectionMode;
  // Identity-matched selection (parity with the flat MessageRow's isSelectedRow): a GTD sidebar
  // deep-link opens a different DB copy of the same mail, so match the head or any cached
  // sub-message on message_id, not just the raw id, or the inbox thread row won't light up.
  const selectedHere = isSelectedRow(message, selectedMessageId, selectedMid, selectedAcct)
    || !!threadMsgs?.some(m => isSelectedRow(m, selectedMessageId, selectedMid, selectedAcct));
  // The lingering "last viewed" glow is desktop-only (parity with the flat MessageRow, which
  // gates it with `lastViewed && !isMobile`). On mobile there is no persistent reading pane, so
  // a row staying highlighted after you swipe back from a message reads as a stuck selection.
  const isLastViewed = selectedHere
    || (!isMobile && (lastViewedMessageId === message.id
    || (lastViewedMessageId && threadMsgs?.some(m => m.id === lastViewedMessageId))));
  const bgDefault = touchRows ? 'var(--bg-primary)' : 'transparent';
  const rowBg = isChecked
    ? 'var(--accent-dim)'
    : (isExpanded ? 'var(--bg-secondary)' : (hovered ? 'var(--bg-tertiary)' : (isLastViewed ? 'var(--accent-glow)' : bgDefault)));
  const leftActionView = getSwipeActionView(swipeRightAction, message, t, unreadCount);
  const rightActionView = getSwipeActionView(swipeLeftAction, message, t, unreadCount);

  return (
    <div data-msgid={message.id} data-checked={isChecked} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
      {/* Swipe container wraps only the header row */}
      <div style={{ position: 'relative', overflow: 'hidden' }}>

      {touchRows && <SwipeBackground side="left" actionView={leftActionView} innerRef={swipeBgLeftRef} />}
      {touchRows && <SwipeBackground side="right" actionView={rightActionView} innerRef={swipeBgRightRef} />}

      {/* Thread header row */}
      <div
        className={`md-message-row${touchRows ? ' no-callout' : ''}`} data-avatar={showAvatar} data-selection={selectionMode}
        ref={contentRef}
        // Drag-to-folder (#130). Threading renders every row through ThreadRow, which never
        // had drag wired up — so with conversations on, no row was draggable and the browser
        // fell back to selecting the row's text. Never a regression: the two features simply
        // never worked together. The payload carries the thread id so the drop resolves the
        // whole conversation from the server; see handleRowDragStart.
        draggable={!touchRows}
        onDragStart={!touchRows && onDragStart ? (e) => onDragStart(e, message) : undefined}
        onMouseEnter={() => !isMobile && setHovered(true)}
        onMouseLeave={() => !isMobile && setHovered(false)}
        onClick={selectionMode ? (e) => {
          if (tappedRef.current) { tappedRef.current = false; return; }
          if (e.shiftKey && onRangeSelect) { onRangeSelect(message.id); }
          else { onToggleSelect(message.id); }
        } : (e) => {
          // #220: same modifier-click entry as the flat MessageRow. The browser smoke
          // caught this row type missing it — dev defaults to threaded view, so the
          // jsdom tests (threadedView: false) never exercised ThreadRow.
          if (!isMobile && (e.ctrlKey || e.metaKey || e.shiftKey) && onModifierSelect) {
            e.preventDefault();
            onModifierSelect(message.id, e.shiftKey);
            return;
          }
          if (tappedRef.current) { tappedRef.current = false; return; }
          onThreadClick();
        }}
        onContextMenu={e => {
          if (tappedRef.current || isTouchContextMenu(e)) { e.preventDefault(); return; }
          if (!isMobile) onContextMenu(e, message);
        }}
        style={{
          display: 'flex', alignItems: 'flex-start', gap: 12,
          padding: '11px 14px', cursor: 'pointer',
          background: rowBg, transition: 'background 0.1s',
          position: 'relative',
          willChange: touchRows ? 'transform' : undefined,
        }}
      >
        {!selectionMode && unreadCount > 0 && <span className="md-unread-indicator" role="img" aria-label={t('messageList.unread')} />}
        {showAvatar && <RowAvatar message={message} checked={isChecked} selectionMode={selectionMode}
          interactive={hasAvatar && !!onAvatarClick} onClick={event => {
            event.stopPropagation();
            if (tappedRef.current) { tappedRef.current = false; return; }
            if (selectionMode) {
              if (event.shiftKey && onRangeSelect) onRangeSelect(message.id);
              else onToggleSelect(message.id);
            } else onAvatarClick?.(message.id);
          }} />}

        <div style={{ flex: 1, minWidth: 0 }}>
          {/* Row 1: sender + badge + date */}
          <div className="md-row-header">
            <div className="md-row-sender" style={{ flexBasis: messageCount > 1 ? 128 : 80 }}>
              {showAccount && (
                <AccountMark accountId={message.account_id} color={message.account_color || '#6366f1'} size={6} />
              )}
              <span className="md-row-sender-text" style={{
                fontSize: 'var(--md-sys-typescale-body-large-size)', fontWeight: unreadCount > 0 ? 'var(--md-sys-typescale-title-medium-emphasized-weight)' : 500,
                color: 'var(--text-primary)',
                overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1,
              }}>
                {message.from_name || message.from_email || t('common.unknown', 'Unknown')}
              </span>
              {messageCount > 1 && (
                <MaterialButton variant="text" className="md-row-inline-action md-thread-toggle"
                  type="button"
                  aria-expanded={isExpanded}
                  aria-label={`${isExpanded ? t('message.aiCollapse') : t('messageList.showAll')} (${messageCount})`}
                  onClick={(e) => { e.stopPropagation(); onThreadToggle(); }}

                >
                  <MaterialIcon name="expand_more" />
                  {messageCount}
                </MaterialButton>
              )}
            </div>
            <div className="md-row-metadata">
              {message.has_attachments && (
                <MaterialIcon name="attach_file" className="md-row-attachment" size={18} />
              )}
              {isStarredRow(message) && (
                <MaterialButton variant="icon" data-testid="thread-row-star" className="md-row-inline-action md-row-star"
                  aria-label={t('messageList.swipeUnstar')}
                  aria-pressed={true}
                onClick={e => { e.stopPropagation(); onStar(e, message); }}
                  style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', display: 'flex', alignItems: 'center' }}
                >
                  <StarIcon filled />
                </MaterialButton>
              )}
              <span className="md-row-time" style={{ fontSize: 'var(--md-sys-typescale-body-small-size)', color: 'var(--text-tertiary)' }}><RowTime message={message} /></span>
              {isMobile && !selectionMode && onContextMenu && (
                <RowMenuButton label={t('message.more')} onOpen={e => onContextMenu(e, message)} />
              )}
            </div>
          </div>
          {/* Row 2: subject */}
          <div className="md-row-subject" style={{
            display: 'flex', alignItems: 'center', gap: 4,
            fontSize: 'var(--md-sys-typescale-body-medium-size)', fontWeight: unreadCount > 0 ? 'var(--md-sys-typescale-body-emphasized-weight)' : 400,
            color: unreadCount > 0 ? 'var(--text-primary)' : 'var(--text-secondary)',
            marginBottom: 2,
          }}>
            <button type="button" className="md-row-open" data-message-open={message.id}
              aria-current={!selectionMode && selectedHere ? true : undefined} tabIndex={selectionMode ? -1 : undefined}
              style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {message.subject || t('common.noSubject')}
            </button>
            <MessageClassification message={message} compact />

          </div>
          {/* Row 3: snippet */}
          {showMessagePreviews && (
            <div className="md-row-preview" style={{
              fontSize: 'var(--md-sys-typescale-body-small-size)', color: 'var(--text-tertiary)',
              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
            }}>
              {message.snippet || ''}
            </div>
          )}
        <div className="md-row-badges">
          <MessageTags messageId={message.id} />
          <PluginSlot name="message-row-meta" ctx={{ message }} />
          <ReplyDraftIndicator message={message} listRow />
          <SpamBadge message={message} onClick={onExplainSpam} />
        </div>
        </div>
        {hovered && hoverQuickActions && (
          <RowHoverActions
            message={message}
            isRead={unreadCount === 0}
            background={rowBg}
            deleteTitleKey="message.delete"
            onMarkRead={onMarkRead}
            onStar={onStar}
            onDelete={onDelete}
            onMove={onMove}
            onArchive={onArchive}
            onSnooze={onSnooze}
            actions={hoverActionSet}
            rowActionCtx={{ message }}
          />
        )}
      </div>
      </div>{/* end swipe container */}

      {/* Expanded sub-rows */}
      {isExpanded && (
        <div style={{ background: 'var(--bg-secondary)', borderTop: '1px solid var(--border-subtle)' }}>
          {isLoadingThread ? (
            <div style={{ padding: '14px 16px', display: 'flex', justifyContent: 'center' }}>
              <MaterialProgress small />
            </div>
          ) : (threadMsgs || []).map((msg, idx) => (
            <div data-md-state=""
              key={msg.id}
              onClick={e => { e.stopPropagation(); if (!selectionMode) onSelect(msg); }}
              onDoubleClick={onOpenWindow ? (e => { e.stopPropagation(); onOpenWindow(msg); }) : undefined}
              onContextMenu={!isMobile ? (e => { e.preventDefault(); onContextMenu(e, msg); }) : undefined}
              style={{
                display: 'flex', alignItems: 'flex-start', gap: 8,
                padding: '9px 14px 9px 44px',
                cursor: 'pointer', position: 'relative',
                background: selectedMessageId === msg.id || lastViewedMessageId === msg.id ? 'var(--accent-glow)' : 'transparent',
                borderTop: idx > 0 ? '1px solid var(--border-subtle)' : 'none',
                transition: 'background 0.1s',
              }}
              
              
            >
              {!msg.is_read && (
                <div style={{
                  position: 'absolute', left: 28, top: '50%', transform: 'translateY(-50%)',
                  width: 6, height: 6, borderRadius: '50%', background: 'var(--accent)',
                }} />
              )}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <button type="button" className="md-row-open" data-message-open={msg.id}
                    aria-current={!selectionMode && selectedMessageId === msg.id ? true : undefined} disabled={selectionMode}
                    style={{
                      fontSize: 'var(--md-sys-typescale-body-small-size)', fontWeight: msg.is_read ? 400 : 'var(--md-sys-typescale-body-emphasized-weight)',
                      color: msg.is_read ? 'var(--text-secondary)' : 'var(--text-primary)',
                      overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1,
                    }}>
                    {msg.from_name || msg.from_email || t('common.unknown', 'Unknown')}
                  </button>
                  {msg.is_starred && (
                    <MaterialButton variant="icon" data-testid="thread-message-star" aria-label={t('contextMenu.unstar')}
                      onClick={e => onStarMessage?.(e, msg)}>
                      <MaterialIcon name="star" size={16} style={{ fontVariationSettings: '"FILL" 1' }} />
                    </MaterialButton>
                  )}
                  <span style={{ fontSize: 'var(--md-sys-typescale-body-small-size)', color: 'var(--text-tertiary)', flexShrink: 0, marginLeft: 8 }}>
                    {formatDate(msg.date)}
                  </span>
                </div>
                {showMessagePreviews && (
                <div style={{
                  fontSize: 'var(--md-sys-typescale-body-small-size)', color: 'var(--text-tertiary)',
                  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: 1,
                }}>
                  {msg.snippet || ''}
                </div>)}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function MessageRow({ message, selected, lastViewed, isChecked, selectionMode, showAccount, isNarrow, onSelect, onOpenWindow, onToggleSelect, onRangeSelect, onModifierSelect, onAvatarClick, showMobileAvatars, showMessagePreviews, onMarkRead, onStar, onDelete, hoverQuickActions, hoverActionSet, onArchive, onSnooze, onContextMenu, onMove, onDragStart, isMobile, touchRows, swipeLeftAction, swipeRightAction, onSwipeLeft, onSwipeRight, onLongPress, onExitSelection, onExplainSpam }) {
  const { t } = useTranslation();
  const [hovered, setHovered] = useState(false);
  const { contentRef, swipeBgLeftRef, swipeBgRightRef, tappedRef } = useSwipeRow({
    isMobile: touchRows, message, onSwipeLeft, onSwipeRight, onLongPress, onGesture: onExitSelection,
    onTap: isMobile && !selectionMode ? () => onSelect(message) : undefined,
  });

  // On mobile the row content must be opaque — swipe action panels sit behind it
  // and would show through a transparent background.
  const bgDefault = touchRows ? 'var(--bg-primary)' : 'transparent';
  const selectedColor = message.account_color || 'var(--accent)';
  const bg = (selected && !selectionMode)
    ? 'var(--accent-glow)'
    : (isChecked ? 'var(--accent-dim)' : (hovered ? 'var(--bg-tertiary)' : (lastViewed && !isMobile ? 'var(--accent-glow)' : bgDefault)));

  // Avatar is interactive (wide layouts, desktop only) — it handles selection entry
  const hasInteractiveAvatar = !isNarrow && !isMobile && !!onAvatarClick;
  // Preserve the avatar during selection, including opted-in mobile avatars.
  const showAvatar = (!isNarrow && !isMobile) || (isMobile && showMobileAvatars) || selectionMode;

  const leftActionView = getSwipeActionView(swipeRightAction, message, t);
  const rightActionView = getSwipeActionView(swipeLeftAction, message, t);

  const handleClick = (e) => {
    if (tappedRef.current) { tappedRef.current = false; return; }
    if (selectionMode) {
      if (e.shiftKey && onRangeSelect) {
        onRangeSelect(message.id);
      } else {
        onToggleSelect(message.id);
      }
    } else if (!isMobile && (e.ctrlKey || e.metaKey || e.shiftKey) && onModifierSelect) {
      // #220: a modifier-click outside selection mode enters it in one action instead of
      // opening the message. preventDefault stops shift-click's native text selection.
      e.preventDefault();
      onModifierSelect(message.id, e.shiftKey);
    } else {
      onSelect(message);
    }
  };

  const handleAvatarAreaClick = (e) => {
    e.stopPropagation();
    if (tappedRef.current) { tappedRef.current = false; return; }
    if (selectionMode) {
      if (e.shiftKey && onRangeSelect) {
        onRangeSelect(message.id);
      } else {
        onToggleSelect(message.id);
      }
    } else if (onAvatarClick) {
      onAvatarClick(message.id);
    }
  };

  return (
    <div
      data-msgid={message.id} data-checked={isChecked}
      onMouseEnter={() => !isMobile && setHovered(true)}
      onMouseLeave={() => !isMobile && setHovered(false)}
      style={{
        position: 'relative',
        overflow: 'hidden',
        borderBottom: '1px solid var(--border-subtle)',
      }}
    >
      {touchRows && <SwipeBackground side="left" actionView={leftActionView} innerRef={swipeBgLeftRef} />}
      {touchRows && <SwipeBackground side="right" actionView={rightActionView} innerRef={swipeBgRightRef} />}

      {/* Foreground row content */}
      <div
        ref={contentRef}
        className={`md-message-row${touchRows ? ' no-callout' : ''}`} data-avatar={showAvatar} data-selection={selectionMode}
        draggable={!touchRows}
        onDragStart={!touchRows ? (e) => onDragStart(e, message) : undefined}
        onClick={handleClick}
        onDoubleClick={onOpenWindow ? (() => onOpenWindow(message)) : undefined}
        onContextMenu={e => {
          if (tappedRef.current || isTouchContextMenu(e)) { e.preventDefault(); return; }
          if (!isMobile) onContextMenu(e, message);
        }}
        style={{
          '--md-row-content-top': 'var(--layout-row-py, 11px)',
          padding: 'var(--layout-row-py, 11px) var(--layout-row-px, 14px)',
          cursor: 'pointer', background: bg, transition: 'background 0.1s',
          position: 'relative',
          willChange: touchRows ? 'transform' : undefined,
          boxShadow: (selected && !selectionMode && !isMobile)
            ? `inset 0 0 0 1px ${selectedColor}22`
            : undefined,
        }}
      >
      {/* Selected row left accent rail */}
      {selected && !selectionMode && (
        <div style={{
          position: 'absolute', left: 0, top: 0, bottom: 0, width: 3,
          background: message.account_color || 'var(--accent)',
          borderRadius: '0 2px 2px 0',
        }} />
      )}
      {!selectionMode && !message.is_read && <span className="md-unread-indicator" role="img" aria-label={t('messageList.unread')} />}
      <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
        {showAvatar && <RowAvatar message={message} checked={isChecked} selectionMode={selectionMode}
          interactive={hasInteractiveAvatar} onClick={handleAvatarAreaClick} />}
        <div style={{ flex: 1, minWidth: 0 }}>
        {/* Row 1: From + date */}
        <div className="md-row-header">
          <div className="md-row-sender">
            {showAccount && (
              <AccountMark accountId={message.account_id} color={message.account_color || '#6366f1'} size={6} />
            )}
            <span className="md-row-sender-text" style={{
              fontSize: 'var(--md-sys-typescale-body-large-size)', fontWeight: message.is_read ? 500 : 'var(--md-sys-typescale-title-medium-emphasized-weight)',
              color: 'var(--text-primary)',
              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
              flex: 1, minWidth: 0,
            }}>
              {message.from_name || message.from_email || t('common.unknown')}
            </span>
          </div>
          <div className="md-row-metadata">
            {message.has_attachments && (
              <MaterialIcon name="attach_file" className="md-row-attachment" size={18} />
            )}
            {message.is_starred && (
              <MaterialButton variant="icon" className="md-row-inline-action md-row-star"
                aria-label={t('messageList.swipeUnstar')}
                aria-pressed={true}
                onClick={e => { e.stopPropagation(); onStar(e, message); }}
                style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', display: 'flex', alignItems: 'center' }}
              >
                <StarIcon filled />
              </MaterialButton>
            )}
            <span className="md-row-time" style={{ fontSize: 'var(--md-sys-typescale-body-small-size)', color: 'var(--text-tertiary)' }}>
              <RowTime message={message} />
            </span>
            {isMobile && !selectionMode && onContextMenu && (
              <RowMenuButton label={t('message.more')} onOpen={e => onContextMenu(e, message)} />
            )}
          </div>
        </div>

        {/* Row 2: Subject */}
        <div className="md-row-subject" style={{
          display: 'flex', alignItems: 'center', gap: 4,
          fontSize: 'var(--md-sys-typescale-body-medium-size)', fontWeight: message.is_read ? 400 : 'var(--md-sys-typescale-body-emphasized-weight)',
          color: message.is_read ? 'var(--text-secondary)' : 'var(--text-primary)',
          marginBottom: 3,
        }}>
          <button type="button" className="md-row-open" data-message-open={message.id}
            aria-current={!selectionMode && selected ? true : undefined} tabIndex={selectionMode ? -1 : undefined}
            style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {message.subject || t('message.noSubject')}
          </button>
          <MessageClassification message={message} compact />

        </div>

        {/* Row 3: Snippet */}
        {showMessagePreviews && (
          <div className="md-row-preview" style={{ display: 'flex', alignItems: 'center' }}>
            <span style={{
              fontSize: 'var(--md-sys-typescale-body-small-size)', color: 'var(--text-tertiary)',
              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
              flex: 1,
            }}>
              {message.snippet || '\u00a0'}
            </span>
          </div>
        )}
        <div className="md-row-badges">
          <MessageTags messageId={message.id} />
          <PluginSlot name="message-row-meta" ctx={{ message }} />
          <ReplyDraftIndicator message={message} listRow />
          <SpamBadge message={message} onClick={onExplainSpam} />
        </div>
        </div>
      </div>

      {/* Hover actions — absolutely positioned so they never affect row height */}
      {hovered && hoverQuickActions && (
        <RowHoverActions
          message={message}
          isRead={message.is_read}
          background="var(--bg-tertiary)"
          deleteTitleKey="common.delete"
          onMarkRead={onMarkRead}
          onStar={onStar}
          onDelete={onDelete}
          onMove={onMove}
          onArchive={onArchive}
          onSnooze={onSnooze}
          actions={hoverActionSet}
          rowActionCtx={{ message }}
        />
      )}
      </div>
    </div>
  );
}

function BulkBtn({ children, onClick, title, disabled, danger, pressed, expanded }) {
  const [hov, setHov] = useState(false);
  return (
    <MaterialButton variant="icon"
      onClick={onClick}
      title={title}
      aria-pressed={pressed}
      aria-haspopup={expanded === undefined ? undefined : 'menu'}
      aria-expanded={expanded}
      disabled={disabled}
      onMouseEnter={() => { if (!disabled) setHov(true); }}
      onMouseLeave={() => setHov(false)}
      style={{
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        padding: '5px 7px', borderRadius: 'var(--md-sys-shape-corner-small)',
        cursor: disabled ? 'not-allowed' : 'pointer',
        border: `1px solid ${hov && !disabled ? (danger ? 'var(--red, #ef4444)' : 'var(--accent)') : 'var(--border)'}`,
        background: hov && !disabled ? (danger ? 'rgba(239,68,68,0.1)' : 'var(--accent-dim)') : 'var(--bg-tertiary)',
        color: disabled ? 'var(--text-tertiary)' : (hov && danger ? 'var(--red, #ef4444)' : (hov ? 'var(--accent)' : 'var(--text-secondary)')),
        opacity: disabled ? 0.5 : 1,
        transition: 'all 0.15s',
        flexShrink: 0,
      }}
    >
      {children}
    </MaterialButton>
  );
}

// Mobile-only per-message overflow ("⋯") button. Touch devices have no
// right-click, so this is how a list row reaches the full labeled context menu
// (Snooze, Reply, Move, Star, Select, etc.). Desktop keeps native right-click.
function RowMenuButton({ onOpen, label }) {
  return (
    <MaterialButton variant="icon" className="md-row-inline-action"
      onClick={e => { e.stopPropagation(); onOpen(e); }}
      aria-label={label}
      style={{
        background: 'none', border: 'none', cursor: 'pointer',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        padding: 4,
        color: 'var(--text-tertiary)',
      }}
    >
      <MaterialIcon name="more_horiz" />
    </MaterialButton>
  );
}

// Portaled so the selection toolbar's horizontal scroll area cannot clip its menu.
function BulkSpamMenu({ anchorRef, action, onClose, onAction, t }) {
  const menuRef = useRef(null);
  const [position, setPosition] = useState(null);
  useMenuFocus(menuRef, onClose);
  useLayoutEffect(() => {
    const menu = menuRef.current;
    const anchor = anchorRef.current;
    const place = () => {
      const a = anchor.getBoundingClientRect();
      const m = menu.getBoundingClientRect();
      const vars = getComputedStyle(document.documentElement);
      const top = (parseFloat(vars.getPropertyValue('--sat')) || 0) + 8;
      const bottom = window.innerHeight - (parseFloat(vars.getPropertyValue('--sab')) || 0) - 8;
      setPosition({
        left: Math.max(8, Math.min(a.right - m.width, window.innerWidth - m.width - 8)),
        top: Math.max(top, Math.min(a.bottom + 4, bottom - m.height)),
      });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(menu);
    window.addEventListener('resize', place);
    return () => { observer.disconnect(); window.removeEventListener('resize', place); };
  }, [anchorRef]);
  return createPortal(<div ref={menuRef} data-bulk-spam-menu="" role="menu" aria-label={t('message.more')}
    style={{ position: 'fixed', ...position, visibility: position ? 'visible' : 'hidden', zIndex: 4000,
      minWidth: 190, maxWidth: 'calc(100vw - 16px)', maxHeight: 'calc(var(--app-height, 100dvh) - var(--sat, 0px) - var(--sab, 0px) - 16px)', overflowY: 'auto' }}>
    <MaterialButton type="button" role="menuitem" variant="menu" disabled={!action.enabled}
      aria-label={t(action.action === 'ham' ? 'contextMenu.markAsHam' : 'contextMenu.markAsSpam')}
      title={action.pending ? t('common.loading') : undefined} onClick={onAction}>
      <MaterialIcon name={action.action === 'ham' ? 'verified_user' : 'report'} />
      {t(action.action === 'ham' ? 'contextMenu.markAsHam' : 'contextMenu.markAsSpam')}
    </MaterialButton>
  </div>, document.body);
}
