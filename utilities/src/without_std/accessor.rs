use sp_std::collections::BTreeMap;

use crate::container::{Container, IndexedContainer, btreemap_with};

pub trait Accessor<Key: 'static, C: Container> {
	// fn access<'a, A: 'a, B>(
	// 	&self,
	// 	c: &'a C::Of<A>,
	// 	f: impl (Fn(Key, &'a A) -> B) + 'static,
	// ) -> impl Iterator<Item = B>;

	fn entries_in<'a, A: 'a>(&self, c: &'a C::Of<A>) -> impl Iterator<Item = (&'a Key, &'a A)>;
}

struct GetEntry<Key>(Key);

impl<Key: Ord + Clone + 'static> Accessor<Key, btreemap_with<Key>> for GetEntry<Key> {
	fn entries_in<'a, A: 'a>(
		&self,
		c: &'a BTreeMap<Key, A>,
	) -> impl Iterator<Item = (&'a Key, &'a A)> {
		c.get_key_value(&self.0).into_iter()
	}
}

// struct GetAll<Key>(scale_info::prelude::marker::PhantomData<Key>);

struct GetAll;

impl<Key: Ord + 'static> Accessor<Key, btreemap_with<Key>> for GetAll {
	fn entries_in<'a, A: 'a>(
		&self,
		c: &'a BTreeMap<Key, A>,
	) -> impl Iterator<Item = (&'a Key, &'a A)> {
		c.iter()
	}
}

pub trait Filter<Key: 'static + Ord, C: IndexedContainer> = Accessor<Key, C::Of<Key>>;