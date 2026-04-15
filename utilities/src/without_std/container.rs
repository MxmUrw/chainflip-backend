use sp_std::collections::btree_map::BTreeMap;

pub trait Container {
	type Of<A>;
}

impl<Key: Ord> Container for BTreeMap<Key, !> {
	type Of<A> = BTreeMap<Key, A>;
}

pub trait HasKey {
	type Key: 'static;
}

impl<Key: 'static> HasKey for BTreeMap<Key, !> {
	type Key = Key;
}