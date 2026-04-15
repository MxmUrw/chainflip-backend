use sp_std::collections::btree_map::BTreeMap;

use crate::container::{Container, HasKey};

pub trait Accessor<C: Container + HasKey> {
	fn iter_key_values_from<'a, A: 'a>(&self, c: &'a C::Of<A>) -> impl Iterator<Item = (&'a C::Key, &'a A)>;
}

pub struct GetEntry<Key>(Key);

impl<Key: Ord + Clone + 'static> Accessor<BTreeMap<Key, !>> for GetEntry<Key> {
	fn iter_key_values_from<'a, A: 'a>(
		&self,
		c: &'a BTreeMap<Key, A>,
	) -> impl Iterator<Item = (&'a Key, &'a A)> {
		c.get_key_value(&self.0).into_iter()
	}
}

pub struct GetAll;

impl<Key: Ord + 'static> Accessor<BTreeMap<Key, !>> for GetAll {
	fn iter_key_values_from<'a, A: 'a>(
		&self,
		c: &'a BTreeMap<Key, A>,
	) -> impl Iterator<Item = (&'a Key, &'a A)> {
		c.iter()
	}
}
