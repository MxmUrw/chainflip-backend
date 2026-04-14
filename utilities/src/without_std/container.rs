use std::collections::BTreeMap;

use crate::define_empty_struct;

pub trait Container {
	type Of<A>;
}

pub struct btreemap_with<Key> {
	key: scale_info::prelude::marker::PhantomData<Key>,
}

impl<Key: Ord> Container for btreemap_with<Key> {
	type Of<A> = BTreeMap<Key, A>;
}

pub trait IndexedContainer {
	type Of<Key: Ord>: Container;
}

pub struct btreemap; 

impl IndexedContainer for btreemap {
	type Of<Key: Ord> = btreemap_with<Key>;
}