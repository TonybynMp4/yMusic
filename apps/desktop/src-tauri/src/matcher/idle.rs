//! Holds the loaded model, and drops it when it is asked to or once it has sat
//! unused for a while.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, TryLockError};
use std::time::{Duration, Instant};

pub(super) struct IdleSlot<T> {
    /// Locked for as long as the value is in use, which can be seconds.
    state: Arc<Mutex<State<T>>>,
    /// How many times `unload_and` was called. Kept outside the lock, so work
    /// waiting for its turn is stale from the moment of the call.
    unloads: Arc<AtomicU64>,
    limit: Duration,
}

struct State<T> {
    loaded: Option<Loaded<T>>,
    /// Whether a task is already waiting to unload it. Only one ever does.
    watched: bool,
}

struct Loaded<T> {
    value: T,
    last_used: Instant,
}

/// Taken when a request arrives, so one that reaches its turn after an unload
/// can tell it is no longer wanted.
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Ticket(u64);

impl<T> Clone for IdleSlot<T> {
    fn clone(&self) -> Self {
        Self {
            state: Arc::clone(&self.state),
            unloads: Arc::clone(&self.unloads),
            limit: self.limit,
        }
    }
}

impl<T: Send + 'static> IdleSlot<T> {
    pub(super) fn new(limit: Duration) -> Self {
        Self {
            state: Arc::new(Mutex::new(State {
                loaded: None,
                watched: false,
            })),
            unloads: Arc::new(AtomicU64::new(0)),
            limit,
        }
    }

    fn lock(&self) -> MutexGuard<'_, State<T>> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub(super) fn ticket(&self) -> Ticket {
        Ticket(self.unloads.load(Ordering::SeqCst))
    }

    #[cfg(test)]
    pub(super) fn is_loaded(&self) -> bool {
        self.lock().loaded.is_some()
    }

    /// Drops what is loaded, voids every ticket given so far, and runs `after`
    /// before anything can be loaded again.
    pub(super) fn unload_and<R>(&self, after: impl FnOnce() -> R) -> R {
        self.unloads.fetch_add(1, Ordering::SeqCst);
        let mut state = self.lock();
        state.loaded = None;
        after()
    }

    /// Runs `work` on the loaded value, loading it first if it isn't. None when
    /// `ticket` was voided or `load` had nothing to load.
    pub(super) fn with<R, E>(
        &self,
        ticket: Ticket,
        load: impl FnOnce() -> Result<Option<T>, E>,
        work: impl FnOnce(&mut T) -> Result<R, E>,
    ) -> Result<Option<R>, E> {
        let mut state = self.lock();
        if ticket != self.ticket() {
            return Ok(None);
        }
        if state.loaded.is_none() {
            let Some(value) = load()? else {
                return Ok(None);
            };
            state.loaded = Some(Loaded {
                value,
                last_used: Instant::now(),
            });
        }
        let loaded = state.loaded.as_mut().expect("loaded above");
        let result = work(&mut loaded.value);
        loaded.last_used = Instant::now();
        self.watch(&mut state);
        result.map(Some)
    }

    /// Starts the one task that unloads the value after `limit` unused. It
    /// sleeps for what is left each time, since the value may have been used
    /// again in the meantime.
    fn watch(&self, state: &mut State<T>) {
        if state.watched {
            return;
        }
        let Ok(runtime) = tokio::runtime::Handle::try_current() else {
            return;
        };
        state.watched = true;
        let slot = self.clone();
        runtime.spawn(async move {
            while let Some(left) = slot.unload_if_idle() {
                tokio::time::sleep(left).await;
            }
        });
    }

    /// How long until the value has been idle for `limit`. None once it is gone.
    fn unload_if_idle(&self) -> Option<Duration> {
        let mut state = match self.state.try_lock() {
            Ok(state) => state,
            Err(TryLockError::Poisoned(e)) => e.into_inner(),
            // In use right now, so not idle, and not worth blocking for.
            Err(TryLockError::WouldBlock) => return Some(self.limit),
        };
        let left = state
            .loaded
            .as_ref()
            .map(|loaded| self.limit.saturating_sub(loaded.last_used.elapsed()))
            .filter(|left| !left.is_zero());
        if left.is_none() {
            state.loaded = None;
            state.watched = false;
        }
        left
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    type Use = Result<Option<u32>, ()>;

    fn use_slot(slot: &IdleSlot<u32>, ticket: Ticket) -> Use {
        slot.with(ticket, || Ok(Some(7)), |value| Ok(*value))
    }

    #[test]
    fn unloads_only_after_the_whole_limit_unused() {
        tauri::async_runtime::block_on(async {
            let limit = Duration::from_millis(600);
            let slot = IdleSlot::new(limit);
            assert_eq!(use_slot(&slot, slot.ticket()), Ok(Some(7)));

            // Used again partway: the first wait ends with time still left.
            tokio::time::sleep(limit * 2 / 3).await;
            assert_eq!(use_slot(&slot, slot.ticket()), Ok(Some(7)));
            tokio::time::sleep(limit * 2 / 3).await;
            assert!(slot.is_loaded(), "used less than the limit ago");
            tokio::time::sleep(limit).await;
            assert!(!slot.is_loaded(), "unused for longer than the limit");

            // Loaded again, it is watched again.
            assert_eq!(use_slot(&slot, slot.ticket()), Ok(Some(7)));
            tokio::time::sleep(limit * 2).await;
            assert!(!slot.is_loaded());
        });
    }

    #[test]
    fn only_one_task_watches_it() {
        tauri::async_runtime::block_on(async {
            let slot = IdleSlot::new(Duration::from_secs(60));
            for _ in 0..5 {
                use_slot(&slot, slot.ticket()).unwrap();
                slot.unload_and(|| ());
            }
            use_slot(&slot, slot.ticket()).unwrap();
            tokio::time::sleep(Duration::from_millis(50)).await;
            // The slot itself and the one watcher.
            assert!(Arc::strong_count(&slot.state) <= 2);
        });
    }

    #[test]
    fn work_queued_before_an_unload_does_not_load_it_again() {
        let slot = IdleSlot::new(Duration::from_secs(60));
        let queued = slot.ticket();
        slot.unload_and(|| ());
        assert_eq!(use_slot(&slot, queued), Ok(None));
        assert!(!slot.is_loaded());
        assert_eq!(use_slot(&slot, slot.ticket()), Ok(Some(7)));
    }
}
