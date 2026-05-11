pub mod __external {
	pub use codec;
	pub use serde::{Deserialize, Serialize};
}

/// Adds #[derive] statements for commonly used traits. These are currently: Debug, Clone,
/// PartialEq, Eq, Encode, Decode, Serialize, Deserialize
#[macro_export]
macro_rules! derive_common_traits {
	($($Definition:tt)*) => {
		#[derive(
			Debug, Clone, PartialEq, Eq, $crate::__external::codec::Encode, $crate::__external::codec::Decode, $crate::__external::codec::DecodeWithMemTracking,
		)]
		#[derive($crate::__external::Deserialize, $crate::__external::Serialize)]
		#[serde(bound(deserialize = "", serialize = ""))]
		$($Definition)*
	};
}
pub use derive_common_traits;

/// Adds #[derive] statements for commonly used traits, *without* adding bounds on eventual type
/// parameters. The implemented traits are: Debug, Clone, PartialEq, Eq, Encode, Decode, Serialize,
/// Deserialize.
#[macro_export]
macro_rules! derive_common_traits_no_bounds {
	($($Definition:tt)*) => {
		#[derive_where::derive_where(
			Debug, Clone, PartialEq, Eq;
		)]
		#[derive($crate::__external::codec::Encode, $crate::__external::codec::Decode, $crate::__external::codec::DecodeWithMemTracking)]
		#[codec(encode_bound())]
		#[derive($crate::__external::Deserialize, $crate::__external::Serialize)]
		#[serde(bound(deserialize = "", serialize = ""))]
		$($Definition)*
	};
}
pub use derive_common_traits_no_bounds;

/// Adds #[derive] statements for commonly used traits, including `Validate`. Automatically
/// generates the body of the struct, containing just a PhantomData with all type variables.
/// Use like:
///
/// use utilities::macros::define_empty_struct;
/// define_empty_struct! {
///     struct SomeStruct<A: Ord, B: 'static>;
/// }
#[macro_export]
macro_rules! define_empty_struct {
	(
		[$name:ident $(: $path:path)?, $($rest:tt)*]
		[$($names:tt)*]
		[$($names_and_bounds:tt)*]
		$(#[$meta:meta])*
		$vis:vis struct $struct_name:ident
	) => {
		cf_utilities::define_empty_struct!{
			[$($rest)*]
			[$($names)* $name, ]
			[$($names_and_bounds)* $name $(:$path)?, ]
			$(#[$meta])*
			$vis struct $struct_name
		}
	};
	(
		[$name:ident: $l:lifetime, $($rest:tt)*]
		[$($names:tt)*]
		[$($names_and_bounds:tt)*]
		$(#[$meta:meta])*
		$vis:vis struct $struct_name:ident
	) => {
		cf_utilities::define_empty_struct!{
			[$($rest)*]
			[$($names)* $name, ]
			[$($names_and_bounds)* $name:$l, ]
			$(#[$meta])*
			$vis struct $struct_name
		}
	};

	// handling the last entry
	( [$name:ident $(: $path:path)? >;]  $($rest:tt)* ) => { cf_utilities::define_empty_struct!{ [ $name $(:$path)?, >; ] $($rest)* }};
	( [$name:ident: $l:lifetime >;] $($rest:tt)* ) => { cf_utilities::define_empty_struct!{ [ $name:$l, >; ] $($rest)* }};

	// the main branch
	(
		[>;]
		[$($names:tt)*]
		[$($names_and_bounds:tt)*]
		$(#[$meta:meta])*
		$vis:vis struct $struct_name:ident
	) => {
		cf_utilities::derive_common_traits!{
			#[derive(scale_info::TypeInfo, frame_support::DefaultNoBound)]
			#[scale_info(skip_type_params(T, I))]
			$(#[$meta])*
			$vis struct $struct_name<$($names_and_bounds)*>
			(
				sp_std::marker::PhantomData
				<
				($($names)*)
				>
			);

			impl<$($names_and_bounds)*> cf_traits::Validate for $struct_name<$($names)*> {
				type Error = ();

				fn is_valid(&self) -> Result<(), Self::Error> {
					Ok(())
				}
			}
		}
	};
	// This is a special case handling structs without type parameters
	(
		$(#[$meta:meta])* $vis:vis struct $struct_name:ident;
	) => {
		cf_utilities::derive_common_traits!{
			#[derive(scale_info::TypeInfo, frame_support::DefaultNoBound)]
			#[derive(PartialOrd, Ord)]
			$(#[$meta])*
			$vis struct $struct_name {}
		}
		#[cfg(test)]
		impl proptest::prelude::Arbitrary for $struct_name {
			type Parameters = ();
			type Strategy = impl proptest::prelude::Strategy<Value = Self> + Clone + Sync + Send;
			fn arbitrary_with(_args: Self::Parameters) -> Self::Strategy {
				proptest::prelude::Just(Default::default())
			}
		}
		impl cf_traits::Validate for $struct_name {
			type Error = ();
			fn is_valid(&self) -> Result<(), Self::Error> {
				Ok(())
			}
		}
	};
	// This is the entry point for structs with type parameters
	(
		$(#[$meta:meta])* $vis:vis struct $struct_name:ident<$($rest:tt)*
	) => {
		cf_utilities::define_empty_struct!{
			[$($rest)*]
			[]
			[]
			$(#[$meta])*
			$vis struct $struct_name
		}
	};
}
pub use define_empty_struct;

/// Syntax sugar for implementing multiple traits for a single type.
/// All attributes (e.g. `#[doc]`, `#[async_trait::async_trait]`, etc.) placed
/// before a trait block are forwarded to the generated `impl` item.
///
/// Example use:
///
/// impls! {
///     for u8:
///     Clone {
///         ...
///     }
///     Copy {
///         ...
///     }
///     #[async_trait::async_trait]
///     SomeAsyncTrait {
///         ...
///     }
/// }
pub macro impls {
	// trait implementation
    (for $name:ty $(where ($($bounds:tt)*))? :
	$(#[$meta:meta])* $($trait:ty)?  $(where ($($trait_bounds:tt)*))? {$($trait_impl:tt)*}
	$($rest:tt)*
	) => {
        $(#[$meta])*
        impl$(<$($bounds)*>)? $($trait for)? $name
		$(where $($trait_bounds)*)?
		{
            $($trait_impl)*
        }
        impls!{for $name $(where ($($bounds)*))? : $($rest)*}
    },
	// end of implementations
    (for $name:ty $(where ($($bounds:tt)*))? :) => {}
}

/// Syntax sugar for implementing multiple hooks for a single type.
/// All attributes placed before a hook block are forwarded to the generated
/// `impl` item.
///
/// Example use:
///
/// ```ignore
/// hook_impls! {
///     for MyStruct<A> where (A: Clone):
///
///     fn(&mut self, (fst, snd): (A,A)) -> A {
///         fst
///     }
///
///     fn(&mut self, _input: ()) -> A {
///         ...
///     }
/// }
/// ```
pub macro hook_impls {
	// hook implementation
    (for $name:ty $(where ($($bounds:tt)*))? :
	$(#[$meta:meta])* fn(&mut $self:ident, $args:tt: $input_ty:ty) -> $output_ty:ty
	$(where ($($trait_bounds:tt)*))? {$($trait_impl:tt)*}
	$($rest:tt)*
	) => {
        $(#[$meta])*
        impl$(<$($bounds)*>)? cf_traits::Hook<($input_ty, $output_ty)> for $name
		$(where $($trait_bounds)*)?
		{
			fn run(&mut $self, $args: $input_ty) -> $output_ty {
            	$($trait_impl)*
			}
        }
        hook_impls!{for $name $(where ($($bounds)*))? : $($rest)*}
    },
	// end of implementations
    (for $name:ty $(where ($($bounds:tt)*))? :) => {}
}

#[macro_export]
/// This macro prevents `cargo fmt` from messing up the formatting.
macro_rules! cargo_fmt_ignore {
	($($tokens:tt)*) => {
		$($tokens)*
	};
}

pub macro versioned {
	(
		struct $Name:ident {
			$(
				$field: ident : $field_ty:ty
			),*
		}
	) => {
		
	}
}

trait Migration<To> {
	type From;
}

struct IdentityMigration<X>(std::marker::PhantomData<X>);

impl<X> Migration<X> for IdentityMigration<X> {
	type From = X;
}

impl<X> Migration2 for IdentityMigration<X> {
	type From = X;
	type To = X;
}

trait Migration2 {
	type From;
	type To;
}

trait Versions {
	type Version_2_0;
	type Version_2_1;
}

type Source<M: Migration2> = M::From;
type Target<M: Migration2> = M::To;

trait Migrations<Current>
{
	type M1: Migration2<To = Source<Self::M2>> = IdentityMigration<Source<Self::M2>>;
	type M2: Migration2<To = Source<Self::M3>> = IdentityMigration<Source<Self::M3>>;
	type M3: Migration2<To = Current> = IdentityMigration<Current>;
}

struct BigObject {

}


// #[allow(non_camel_case_types)]
// trait Migrations<Current>: 
// 	Versions<Version_2_0 = <Self::To_2_1 as Migration<Self::Version_2_1>>::From> 
// {
// 	type To_2_1: Migration<Self::Version_2_1> = IdentityMigration<Self::Version_2_1>;
// 	type To_Current: Migration<Current>;
// }



struct Test<Migration = ()> {
	balance: Migration::After<u8>
}

impl Migration<V_2_2, V_2_3> {

}