# A tour of Tuff

Tuff is a small, statically checked language. This tour takes you from a first expression to references and borrowing. Read it in order: each chapter builds on the ones before.

1. [First programs](#1-first-programs)
2. [Numbers and booleans](#2-numbers-and-booleans)
3. [Variables and blocks](#3-variables-and-blocks)
4. [Control flow](#4-control-flow)
5. [Functions](#5-functions)
6. [Arrays](#6-arrays)
7. [Structs](#7-structs)
8. [Patterns and match](#8-patterns-and-match)
9. [Unions, aliases, and is](#9-unions-aliases-and-is)
10. [References](#10-references)
11. [Moves and borrows](#11-moves-and-borrows)
12. [Objects from functions](#12-objects-from-functions)
13. [Methods](#13-methods)
14. [Extern fns](#14-extern-fns)
15. [When something goes wrong](#15-when-something-goes-wrong)

## 1. First programs

A Tuff program is a list of statements followed by one final expression. The value of that expression is the result.

<!-- expect: 7 -->
```tuff
let x = 3;
x + 4
```

This program gives `7`. The result must be a number or a boolean; a program cannot end in an array, a struct, or a reference. A boolean result is reported as 1 for `true` and 0 for `false`.

A `//` comments out the rest of its line, wherever it is, so `1 // note` evaluates to 1. A `/* */` comments out the text between its markers, which may run over several lines, so `1 /* note */ + 2` evaluates to 3. A block comment does not nest: the first `*/` closes it. A `/*` that no `*/` closes is an error.

A program can be at most 65,536 characters long, comments included, and can nest at most 1024 levels deep. While it runs, a 64-bit value is exact. The final result is returned as a number, so it must lie within ±9007199254740991, the safe integer range; a larger result is an error, even when the program is valid.

## 2. Numbers and booleans

A **plain number** is written `5`. A **sized integer** has a fixed range and is written with a suffix: `U8`, `U16`, `U32`, `U64`, `I8`, `I16`, `I32`, `I64`, `USize`, or `ISize`. `U64`, `USize`, `I64`, and `ISize` are 64 bits wide: the unsigned ones hold 0 to 18446744073709551615, and the signed ones hold -9223372036854775808 to 9223372036854775807. `USize` and `ISize` are the same width as `U64` and `I64`.

A plain number takes on a sized type when it meets one in arithmetic:

<!-- expect: 3 -->
```tuff
1 + 2U8
```

The result is a `U8`. The same happens wherever a type is already known: in an assignment, an annotated `let`, an argument, a return value, or the other branch of an `if` or `match`. The value has to fit:

<!-- expect: error overflow -->
```tuff
if (true) { 300 } else { 1U8 }
```

A literal outside its range, or a calculation that leaves it, is an overflow error.

Comparisons do not convert. `let x = 1U8; x == 1` is a type mismatch, so write `x == 1U8`.

One rule decides what fits where, for variables, arguments, results, fields, elements, assignments, and the branches of `if` and `match`.

Division drops the remainder. Plain numbers are exact only within the safe integer range. There are no decimals and no unary minus yet.

### Text

A **Char** is one byte of text, written in single quotes: `'a'`. It is not a number: chars are compared with `==`, `!=`, `<`, `>`, `<=`, and `>=`, and nothing else.

A **string** is written in double quotes. `"hi"` is a `&Str[2]`: a reference to two bytes of text. `&Str` is text of any length, and `Str[L]` is the text itself, with `L` bytes.

<!-- expect: 1 -->
```tuff
fn greets(word : &Str) : Bool => word == "hi";
let s = "hi there";
greets(&s[0..2])
```

Text behaves like an array of chars: `.length`, indexing, ranges, and `for` work on it. It is a type of its own, so it does not mix with `[Char; L]`. `==` and `!=` compare two strings byte by byte.

Text is UTF-8, so a letter outside ASCII takes more than one byte: `"é".length` is 2, and `'é'` is an error. Inside quotes, `\n`, `\t`, `\r`, `\0`, `\\`, `\'`, and `\"` stand for the characters they usually do.

A literal is read-only. There are no owned strings yet.

A program can read the arguments it was run with through `args`, of type `&[&Str]`: one string per argument, in order. With no arguments, `args.length` is 0. `args` is a name that the program can read but not assign. An `out fn` cannot see it, so pass it in as a parameter. A program takes at most 64 arguments, holding at most 1024 bytes of UTF-8 together.

### Operators

From loosest to tightest:

| Operators | Takes | Gives |
| --- | --- | --- |
| `\|\|` | booleans | boolean |
| `&&` | booleans | boolean |
| `==` `!=` `is` | two values of one type | boolean |
| `<` `>` `<=` `>=` | two numbers of one type, or two chars | boolean |
| `+` `-` | two numbers of one type | that type |
| `*` `/` | two numbers of one type | that type |
| `!` (prefix) | a boolean | boolean |

Binary operators group from the left. `&&` and `||` stop as soon as the answer is known. Numbers never turn into booleans, or the reverse. Arrays, structs, and references take no operators, except that `==` and `!=` compare strings, and structs that [say how](#comparing-structs).

## 3. Variables and blocks

`let` creates a variable. Only a `mut` variable can be assigned, and assignment keeps its type. `+=`, `-=`, `*=`, and `/=` work too.

<!-- expect: 6 -->
```tuff
let mut total = 1;
total = 2;
total *= 3;
total
```

You can state a type with `let x : U8 = 5;`. A plain number takes that type if it fits. Any other value must already have it.

An annotation can also refine an integer type with a comparison against a literal, such as `let x : I32 != 0 = 100;`. The comparison is one of `==`, `!=`, `<`, `<=`, `>`, and `>=`, and the bound must lie in the type's range. The bound may also be a constant made of plain numbers and the type's own `MAX` and `MIN`, joined by `+` and `-`, as in `let x : U8 < U8::MAX - 1 = 5;`. The value must satisfy it: `let x : I32 != 0 = 0;` is an error. The value is checked at the let, before the run. It may be a literal, or an `if`, `match`, or block whose results and yields are literals, and a name declared with a refinement that implies the new one, such as `let y : I32 != 0 = x;` after `let x : I32 > 5 = 6;`. A name in a block is not accepted, since it may shadow an outer name. Any other value is an error. Only a let without `mut` takes a refinement, since a later assignment is not checked yet. A struct field may be refined the same way, as in `struct S { x : I32 != 0 }`. Each value given to the field in a struct literal is checked like the value of a refined let, and a field that is `mut` cannot be refined yet. Reading a refined field gives a value that is not refined, so it cannot be given where a refinement is wanted. A parameter may be refined the same way, as in `fn f(x : I32 != 0) : I32 => x;`. Each call checks its argument like the value of a refined let, so `f(0I32)` is an error and `f(y)` needs a refined `y` or a plain `y` that an `if` narrows. The body sees the refinement, in a method as in a fn. A bound outside the range of its type is an error. A contract states no refinement, so a method with a refined parameter does not satisfy a contract. A fn with a refined parameter cannot be used as a value yet, so `let g = f;` is an error, and an `out` parameter cannot be refined yet. A plain number is not accepted where a refined value is wanted.

An `if` narrows a plain integer name that is not `mut`. In the then-branch, `if (y != 0I32)` or `if (y is I32 != 0)` makes `y` refined, so `let x : I32 != 0 = y;` is accepted there. The else-branch gets the opposite, so `if (y != 0I32) ... else { let x : I32 == 0 = y; ... }` is accepted. `&&` narrows by both sides, `||` narrows the else-branch by both, and `!` swaps the branches. The comparison takes the name's own suffix, such as `0I32` for an `I32`. A name declared from a plain number, such as `let y = 5;`, is not narrowed. An `is` test on a union name gives the then-branch the tested type. With a refinement, the else-branch keeps the whole union, since the refinement excludes only some values of that type. After an `if` with no `else` whose then-branch ends in a `return` or a `yield`, the statements after it see the else-branch's narrowing, so `if (y == 0I32) { return 0I32; }` followed by `let x : I32 != 0 = y;` is accepted. The narrowing lasts to the end of the block that holds the `if`, and no `mut` name is narrowed this way.

A variable's name is made of letters, digits, and underscores, and does not start with a digit. These words are reserved: `let`, `mut`, `true`, `false`, `if`, `else`, `while`, `fn`, `struct`, `type`, `this`, `is`, `match`, `case`, `for`, `in`, `yield`, `return`, `Bool`, `U8`, `U16`, `U32`, `U64`, `I8`, `I16`, `I32`, `I64`, `USize`, `ISize`. `_` is reserved too, though a struct field may be named `_`.

Braces open a new scope. A **block expression** ends in a value:

<!-- expect: 11 -->
```tuff
let x = 1;
let y = {
  let z = 10;
  x + z
};
y
```

A **block statement** has no final expression and no `;` after it. It can change outer `mut` variables:

<!-- expect: 2 -->
```tuff
let mut x = 1;
{
  x = 2;
}
x
```

A **yield** leaves the nearest braced block with a value, so the statements after it do not run. Each yield and the block's final value must have one type:

<!-- expect: 100 -->
```tuff
let x = {
  if (true) yield 100;
  0
};
x
```

A **return** leaves the whole function with a value, from inside any blocks and operands around it, so the rest of the function does not run. Its value must have the function's return type. An `out fn` returns in the same way. A return cannot leave a closure, and a function that ends in `this` cannot return:

<!-- expect: 100 -->
```tuff
fn get() => ({
  if (true) return 100;
  0
} + 50);

get()
```

A block expression cannot start a statement. A name must be declared before you use it, and lookup only searches the current scope and the ones around it. Assignment updates the nearest variable of that name.

## 4. Control flow

`if` can be an expression:

<!-- expect: 3 -->
```tuff
if (true) 2 else 3 + 1
```

The `else` branch is a single operand, so this reads as `(if (true) 2 else 3) + 1` and gives `3`. Use braces for anything bigger. After a condition in parentheses, the first branch may be a whole expression, since `else` ends it: `if (i >= n) i + 1 else n`. Only the chosen branch runs, and both must have compatible types.

`if` can also be a statement. Its branches are braced blocks, single assignments, or single expressions ended by `;`, such as `if (c) log(); else x = 2;`, and `else` is optional. `while` is always a statement:

<!-- expect: 10 -->
```tuff
let mut i = 0;
let mut sum = 0;
while (i < 5) {
  sum += i;
  i += 1;
}
sum
```

Conditions must be booleans. A loop may run forever, and calls may nest as deep as the machine holds. A program that runs out of stack or memory crashes its host. `break;` leaves the nearest `while` or `for` loop around it, and the statements after that loop run. It takes no value and no label, and it cannot be written outside a loop body. `continue;` ends this run of the body and goes on with the next one: a `while` loop checks its condition again, and a `for` loop takes its next element. It is written where `break` may be.

<!-- expect: 3 -->
```tuff
let mut i = 0;
while (true) {
  i += 1;
  if (i == 3) break;
}
i
```

<!-- expect: 4 -->
```tuff
let mut sum = 0;
for (element in [1, 2, 3]) {
  if (element == 2) continue;
  sum += element;
}
sum
```

`for` runs its body once for each element of an array. The name in the parentheses is a read-only copy of the element, and the array is borrowed while the loop runs, so the body cannot move or write it:

<!-- expect: 6 -->
```tuff
let array = [1, 2, 3];
let mut sum = 0;
for (element in array) {
  sum += element;
}
sum
```

## 5. Functions

A function has typed parameters, a return type, and one expression as its body:

<!-- expect: 5 -->
```tuff
fn add(a : U8, b : U8) : U8 => a + b;
add(2, 3)
```

Functions obey these rules:

- A function can be called after its declaration. Functions declared one after another, with no other statement between them, can also call each other.
- Its body sees its parameters, the names declared before it, itself, and the functions of its group. A group ends at any other statement and at a second function of one name.
- A function that is called by itself or by an earlier function of its group needs a declared return type. A drop cannot recurse.
- A recursion that never ends stops the run when the stack is full.
- A later declaration with the same name replaces an earlier one.
- Every name in the body must exist, even if you never call the function.
- Function names and variable names are separate.
- A call passes exactly the declared number of arguments, and each one is checked like an annotated `let`.
- A function with no return type has the type of its body: `fn double(x : I32) => x + x;` returns an `I32`. A generic function writes its return type.

A function that returns nothing is declared `Void`. Call it as a statement:

<!-- expect: 2 -->
```tuff
let mut count = 0;
fn bump() : Void => {
  count += 1;
};
bump();
bump();
count
```

You cannot use the result of a `Void` call anywhere, and a `Void` body cannot end in a value or in another `Void` call. That includes a `let` of a block whose result is `Void`. A `Void` body may be empty, and may change outer `mut` variables.

### Generic functions

Type parameters go after the name, and you give them at each call:

<!-- expect: 4 -->
```tuff
fn same<T>(x : T) : T => x;
same<U8>(4)
```

Inside the body, `T` is unknown: you can store it and return it, but not do arithmetic with it. `x is U8` reads the actual value at run time, but does not change what `x` is allowed to do. A function declared inside a generic body cannot use the outer `T` in its own signature.

Write `copy` before a type parameter to say its values are copied, not moved. Reading such a parameter in a `let` or a call leaves it usable, and only a copy type can be passed for it: a number, a boolean, a reference, or a `copy struct`:

<!-- expect: 100 -->
```tuff
fn copyOver<copy T>(param : T) : T => {
  // A useless copy
  let copy = param;
  param
}

copyOver(100)
```

## 6. Arrays

An array has at least one element, all of one type. Index from 0:

<!-- expect: 9 -->
```tuff
let mut a = [1, 2, 3];
a[0] = 7;
a[0] + a[1]
```

The type is written `[U8; 3]`: element type, then length. The length is part of the type, so a `[U8; 2]` can never hold three elements. Elements can be arrays too. Writing needs a `mut` variable. Each array has its own storage.

An index must be proven inside the array before the program runs, or the program is refused. A literal such as `a[1]` is proven when it is below the length, and a negative one never is. A name is proven by a refinement, as in `i : USize < 3`, or inside `if (i < a.length)` when `i` is not `mut`.

`[value; length]` repeats one value of a copy type, and `.length` gives the number of elements as a `USize`. The length may be a `USize` type parameter, and a `USize` value may index an array:

<!-- expect: 5 -->
```tuff
let mut a = [1; 4];
a[2USize] = 2;
if (a.length == 4USize) a[0] + a[1] + a[2] + a[3] else 0
```

## 7. Structs

A struct groups named fields. Only fields declared `mut` can be written:

<!-- expect: 12 -->
```tuff
struct Point { mut x : I32, y : I32 }
let mut p = Point { y : 2I32, x : 1I32 };
p.x = 10I32;
p.x + p.y
```

Give every field exactly once, in any order. A struct may have no fields, `struct Empty {}`, but cannot contain itself. A struct name cannot be declared again where it is already visible. Struct names are separate from variable names. You can write through a longer path, such as `a.b[0].c = 1;`, if every field on the way is `mut`. `+=` and friends do not work on fields or elements yet.

### Generic structs

<!-- expect: 5 -->
```tuff
struct Box<T> { v : T }
let b = Box<U8> { v : 5U8 };
b.v
```

`Box<U8>` and `Box<I32>` are different types.

## 8. Patterns and match

A pattern takes a value apart in a `let`:

<!-- expect: 4 -->
```tuff
let [first, _, mut third] = [1, 2, 3];
third += first;
third
```

For structs, list any of the fields, and rename with `field: name`:

<!-- expect: 1 -->
```tuff
struct Point { x : I32, y : I32 }
let { x: a } = Point { x : 1I32, y : 2I32 };
a
```

An array pattern needs one part per element. Patterns are one level deep. You can put `mut` before the whole pattern or before single names. An empty struct pattern, `{}`, is allowed. In `match` cases and `is` tests, a pattern can also name its struct, as in `case Box<U8> { v } => v;`.

### match

`match` picks the first case that fits:

<!-- expect: 20 -->
```tuff
let n = 2;
match (n) {
  case 1 => 10;
  case 2 => 20;
  case _ => 0;
}
```

The cases must cover every value, `_` comes last, and all results need compatible types.

A case may be a literal or the name of a variable, and it matches as `==` would. So text, chars, and structs work too:

<!-- expect: 12 -->
```tuff
struct Point { x : I32, y : I32 }
let origin = Point { x : 0, y : 0 };
let p = Point { x : 0, y : 0 };
let a = match (p) {
  case origin => 10;
  case _ => 0;
};
let b = match ("up") {
  case "up" => 2;
  case _ => 0;
};
a + b
```

As with `==`, a struct is compared only between two variables, using its `eq` when it has one. Text and struct cases never cover every value, so these matches need `_`.

Arrays and structs use **shape cases**:

<!-- expect: 3 -->
```tuff
match ([1, 2]) {
  case [a, b] => a + b;
}
```

A shape case covers every value of that shape, so you don't need `_`. A shape that cannot fit, such as `[a, b]` for three elements, is an error, and so is a case that can never run. The names exist only in their own case. An array or struct needs at least one shape case, and matching it moves it.

## 9. Unions, aliases, and is

A union, `A | B`, holds a value of one member. Members can be sized types, `Bool`, and structs. Use `is` to find out which you have:

<!-- expect: 2 -->
```tuff
let v : U8 | Bool = true;
if (v is Bool) 2 else 3
```

In the then-branch, `v` is a `Bool`. In the else-branch, it has the remaining types. A union inside a union is flattened into its members. You cannot assign `v` while it is narrowed like this, use an operator on it before narrowing, or borrow it with `&mut`. A value must fit exactly one member, so a plain number that fits two is an error. The compiler must see this before the program runs: it knows the value of a literal, of arithmetic on literals, and of a `let` without `mut` that holds one. A plain number from a `mut` name, an array element, a loop or a pattern is not known, so write it with a suffix, such as `1U8`, unless the union has only one number member that could hold any plain number, such as `I64 | Bool`. To `match` a union of structs, give one named case per member, or `_`. A narrowed name cannot be changed by a function called in that branch either.

`x is T` never fails: it is simply false when the type differs. A plain number matches any sized type whose range holds it.

`is` can also test a shape and name the parts:

<!-- expect: 3 -->
```tuff
let pair = [1, 2];
if (pair is [a, b]) { a + b } else 0
```

The left side must be a plain variable name. A shape that does not match is just `false`, but testing a number or a reference for a shape is an error. The new names are copies, so writing one does not change the original.

`is` binds like `==`, so `1 == 1 is U8` means `(1 == 1) is U8`. Add parentheses when you mean something else.

### Type aliases

<!-- expect: 7 -->
```tuff
type Byte = U8;
type Pair<T> = [T; 2];
let p : Pair<Byte> = [3, 4];
p[0] + p[1]
```

An alias is just another spelling of the same type. It follows the same scope rules as a struct, and may name any type, including another alias. Every parameter of a generic alias must appear in its type. An alias cannot be used to build a struct literal: use the struct's own name.

### Owned types

`type A = B drop f;` declares `A` as an owned type over `B`, where `B` is an array or a struct that is not `copy`. The two hold the same data and can be used in place of each other. What sets `A` apart is that `f` ends its values, in place of any `drop` of `B` (see [Moves and borrows](#11-moves-and-borrows)). `f` is a declared fn that takes a `B`, and comes first. The `type` line is written at the top level, outside every block and fn:

<!-- expect: 100 -->
```tuff
struct Handle { id : I32 }
let mut n = 0;
fn drop(Handle.this) : Void => {
  n += 1;
};
fn closeFile(handle : Handle) : Void => {
  n += 100;
};
type File = Handle drop closeFile;
{
  let file : File = Handle { id : 3 };
}
n
```

- A value becomes an `A` where `A` is declared: a `let`, a parameter, or a result of that type.
- Once it is an `A`, it stays one. Passing it where a `B` is expected keeps `f` as its drop.
- Everything else, such as `==` and receiver functions, comes from `B`.
- A function named after `drop` ends whatever it is given, so the drop of `B` does not run after it, also when you call it yourself.
- What `f` gives is ignored.
- A struct literal uses the struct's own name, not the owned type's.

An owned type may be generic, as in `type Boxed<T> = Pair<T> drop closePair;`, and may be the base of another. Numbers, booleans, and references cannot be the base yet, and an owned type cannot be declared in a namespace.

## 10. References

`&x` points to `x`, and `&mut x` also lets you change it. `*r` reads or writes through a reference:

<!-- expect: 5 -->
```tuff
let mut x = 1;
let r = &mut x;
*r = 5;
x
```

- `&mut x` requires `x` to be `mut`.
- A `&mut T` can be used where a `&T` is wanted.
- `&a[1]` points to one element.
- A reference to an array or struct is used through `r[0]` or `r.x`. `(*r).x` reads the same field, but `*r` alone cannot read the whole value.
- To point a reference somewhere else, declare it `let mut r`.
- The types must match exactly: a plain number does not satisfy `&I32`.
- A reference can go wherever a value can: in a variable, argument, result, field, element, branch, or case. It can never be the operand of an operator.
- Writing through several references, `**r = 1;`, needs the last one to be `&mut`. You may replace a number, boolean, or reference this way.
- Behind a `&mut`, mutability and types must match exactly.
- `*x += 1;` works like `x += 1;`.

A pattern can borrow instead of taking: `let &[a, b] = arr;` gives references to the parts, read with `*a`. The thing borrowed from must be a plain variable. `v is &[a, b]` borrows in the same way. `match` can do the same with `case &[a, b] => *a + *b;`, but then every shape case in that `match` must borrow.

Write `a && (&x == y)` with care: `&&x` is read as the `&&` operator.

### Slices

A **slice** is a reference to part of an array, or to a whole array of any length. Its type is `&[T]`, or `&mut [T]` to write through it:

<!-- expect: 20 -->
```tuff
fn second(values : &[I32]) : I32 => if (values.length > 1USize) values[1] else 0I32;

let mut a = [1I32, 2I32, 3I32, 4I32];
{
  let middle = &mut a[1..3];
  middle[0] = 20I32;
}
second(&a)
```

- `&a[start..end]` holds the elements from `start` up to, not including, `end`. Either end may be left out: `&a[1..]`, `&a[..2]`, `&a[..]`.
- A slice shares the array's elements, so a write through `&mut a[1..3]` changes `a`. It may be empty.
- A slice borrows the whole array, so two slices of one array cannot both be written, even when their ranges do not overlap.
- A slice has no length in its type, so each index and range end must be proven before the program runs:
  - a test of the length, as in `if (s.length > 1USize) s[1]` or `if (s.length >= 1USize) &s[1..]`,
  - an index test, as in `if (i < s.length) s[i]`, when `i` is not `mut`,
  - or a length the compiler can see at a `let`: after `let s = &a[1..3];`, `s[1]` needs no test.
- A `mut` name proves nothing about its slice. To visit every element, use a `for` loop.
- A range with two ends needs both written as literals, with the start at most the end.
- A range is only borrowed: `a[1..3]` without `&` is an error.
- A `for` loop goes through a slice, as in `for (x in &a[1..])`, and a write to the array in the body is an error while the loop runs.

## 11. Moves and borrows

Arrays and structs **move**, unless the struct is declared `copy`. After `let b = a;`, `a` is gone:

<!-- expect: error use-after-move -->
```tuff
let a = [1, 2];
let b = a;
a[0]
```

Passing an array or struct to a function moves it too. Moving one element makes the whole array unusable until you assign that element again. Numbers and booleans are copied, and so is a `copy` struct:

<!-- expect: 7 -->
```tuff
copy struct Point { x : I32, y : I32 }
let pt = Point { x : 3, y : 4 };
let other = pt;
pt.x + other.y
```

A `copy` struct can also be declared in a namespace or a module. Its fields must be numbers, booleans, or other `copy` structs, so an array, a reference, a struct that is not `copy`, or a generic type parameter is an error.

A reference **borrows** its owner until the last time the reference is used. During that time you cannot move or change the owner, and you cannot read it while a `&mut` borrow is still in use:

<!-- expect: error reference-misuse -->
```tuff
let mut x = 1;
let r = &x;
x = 2;
*r
```

A reference also cannot outlive what it points to:

<!-- expect: error reference-misuse -->
```tuff
let r = {
  let x = 1;
  &x
};
*r
```

Tuff checks all of this before the program runs, and it is cautious. A move in one branch or loop counts as a possible move. Taking one field with a pattern moves the whole value. A function that takes a `&mut` may be assumed to store any reference it can see in it. A function that returns references is assumed to borrow from all its reference arguments and everything it uses from outside. What a function does to outer variables happens again at every call. So some programs that would be safe are rejected.

## 12. Objects from functions

`this` is a struct holding the names in scope. A function that ends in `this` needs no return type: its name becomes the struct's type. Only names marked `out` become fields:

<!-- expect: 5 -->
```tuff
fn Point() => {
  out let x = 2;
  let hidden = 100;
  out let y = 3;
  this
}
let p = Point();
p.x + p.y
```

Use `out let mut` for a field you want to change. A later plain `let` of the same name removes the field. `out let` outside a function, or twice for one name, is an error, and a function that does not end in `this` takes its return type from its body.

`this.name` reads or writes a name from the current scope. Inside a function it sees only that function's own names, and `this.f()` follows the same rule. It never reads a field of a struct value.

On its own, `this` also works outside functions. It holds the names visible at that point, not those of closed blocks. Its fields are sorted by name, plain numbers become `I32` fields, numbers are copied, and arrays and structs move with it.

### Namespaces

A `namespace` groups declarations under a name. Members marked `out` are reached from outside with `::`:

<!-- expect: 100 -->
```tuff
namespace Foo {
  out fn get() => 100;
}
Foo::get()
```

- A namespace holds only `fn`, `struct`, `type`, `namespace`, and `module` declarations. A `let` or any statement that runs is rejected.
- `out fn`, `out struct`, `out type`, `out namespace`, and `out module` are reachable by path, such as `Foo::Point { x : 1 }` or `let id : Foo::Id = 1U8;`. Everything else is private.
- An `out module` in a namespace is a value reached by its path, such as `Foo::Bar::M.get()`, and its members work as they do at the top level:

<!-- expect: 2 -->
```tuff
namespace Foo {
  out namespace Bar {
    out module M {
      out let x = 2;
      out fn get() => x;
    }
  }
}
Foo::Bar::M.get()
```
- A namespace's `out fn` takes no receiver.
- A namespace is not a value, so its path alone, such as `Foo::get`, is rejected.

### Modules

A `module` is a singleton: one struct value, named by the module, that holds its `out` fields. Each `out fn` in it takes `&mut` of that value as its receiver, so it can change the fields. The module's final `this` is implied:

<!-- expect: 2 -->
```tuff
module MySingleton {
  out let mut amount = 0;

  out fn increment() => {
    amount += 1;
    MySingleton.this
  }
}

MySingleton
  .increment()
  .increment()
  .amount
```

- A module's members must be `out fn`. A plain `fn` in a module is rejected.
- The module's name is the value itself. It cannot be called, copied, assigned, or declared again, so read it through its members, such as `MySingleton.amount` or `MySingleton.increment()`, or take a reference with `&MySingleton`.
- A member sees the module's fields, the members declared before it or next to it, its own parameters, and the modules declared before its module. It cannot call an outer fn.
- A member may call the `out fn`s of an earlier module, including ones that change it, such as `A.bump()` from `B`. It uses that module in no other way: it cannot read its fields, take it as a value, call it inside a closure, call a method that gives a reference to it, or give it a reference to keep. A method that calls another module cannot be taken as a function value, and does not satisfy a contract.

<!-- expect: 5 -->
```tuff
module A {
  out let mut n = 0;
  out fn bump() : Void => {
    n = 5;
  }
}
module B {
  out fn b() : Void => {
    A.bump();
  }
}
B.b();
A.n
```

Source modules do the same with paths: a member of `lib::B` calls `lib::A.a()`.
- A `let` may take the fields and methods of a module with a pattern, and the module itself is never moved. `let { amount } = MySingleton;` copies each field by name, so a field must be `copy`: a number, a boolean, or a `copy` struct. An array or other struct is an error, and a borrowing pattern takes it instead.
- `let &{ amount } = MySingleton;` binds a reference to every field, and `let &mut { amount } = MySingleton;` binds a writable one. Both forms also bind methods, which are function values that run on the module. A method value keeps the module borrowed, so writing the module while the method value is used later is an error. Calling a method value writes the module, as calling the method by name does, so a `&` reference into the module cannot be used after it, while a `&mut` reference sees the change. The module may be named by a path, as in `let { amount } = Foo::MySingleton;`.
- The pattern names fields and methods in braces, so `let [a] = MySingleton;` is an error, and `&mut` takes only a module, so `let &mut { x } = p;` on a struct is an error.

<!-- expect: 2 -->
```tuff
module MySingleton {
  out let mut amount = 0I32;

  out fn increment(by : I32) : Void => {
    amount += by;
  }
}

let &mut { amount, increment } = MySingleton;
increment(2I32);
*amount
```

A module may also declare types, with `out struct`, `out copy struct`, and `out type`. A type is written as `Module::Name`, or taken by name with a pattern, where `&` and `&mut` apply only to the values beside it. Each name is taken on its own, so a union alias does not bring its members:

<!-- expect: 7 -->
```tuff
module Results {
  out struct Ok<T> { value : T }
  out struct Err<X> { error : X }
  out type Result<T, X> = Ok<T> | Err<X>;
}

let { Result, Ok, Err } = Results;

fn make() : Result<I32, Bool> => Ok<I32> { value : 7I32 };

match (make()) {
  case Ok<I32> { value } => value;
  case Err<Bool> { error } => 0I32;
}
```

A source module, one file of a set, is read the same way. An owned type with a `drop` cannot be declared `out`.

## 13. Methods

### Out functions

An `out fn` inside such a function is a method. It sees the fields, the methods declared before it or next to it, and its own parameters:

<!-- expect: 7 -->
```tuff
fn Counter() => {
  out let start = 4;
  out fn plus(n : I32) => start + n;
  this
}
Counter().plus(3)
```

A method that changes a field says so in its return type. `Void` gives back nothing. `&mut Counter.this` gives back the object, so calls can be chained:

<!-- expect: 2 -->
```tuff
fn Counter() => {
  out let mut amount = 0;
  out fn increment(&mut Counter.this) : &mut Counter.this => {
    amount += 1;
    Counter.this
  }
  this
}
Counter().increment().increment().amount
```

Such a method needs a `mut` variable to be called on, and each field it changes must be declared `mut`. A reference it returns cannot outlive the object, so `let r = Counter().increment();` is rejected. One rough edge: `Counter().increment().amount`, with a single call, is currently rejected too. Store the counter in a `let mut` first.

Some rules for out functions:

- A method may declare any return type, or leave it to be inferred from its body. Apart from `&mut Name.this`, it cannot return a reference.
- A method that takes `&mut this` changes the fields when it declares its result type or gives no value.
- A field and a method cannot share a name.
- A parameter written `out` is a public field of the struct its function returns, so only a function that ends in `this` may use one.
- A method may take `&Counter.this` or another receiver first. It refers to the nearest enclosing function without a return type.
- `out fn` cannot appear in a function with a declared return type, and neither `out let` nor `out fn` can appear inside an out function.
- A method can use `out let` fields declared after it.
- Calling a method that changes the object counts as writing the variable, so an older reference to it can no longer be used.

### Private members

A `let`, parameter, or `fn` that is not `out` is private: the methods use it, and code outside cannot. A private `fn` may take `&this` or `&mut this`. An `out` parameter is a public field, and an `out fn` may itself end in `this`, which gives a struct of its own:

<!-- expect: 100 -->
```tuff
fn Outer() => {
  out fn Inner(out value : I32) => {
    out fn get() => value;
    this
  }

  this
}

let outer = Outer();
let result = outer.Inner(100);
result.value
```

Private means private to one object type: a method of another type cannot read the field either. Since `==` cannot read it, `==` rejects a struct that has a private field, unless the struct declares its own `eq`. A method cannot return, or move out, a private or public field whose value has a `drop`.

### Generic objects and contracts

A function that ends in `this` may have type parameters. A **contract** lists methods, and `type Name satisfies Contract;` states that the objects a function builds have them. A type parameter bounded by a contract can call its methods, and each call runs the method of the type given:

<!-- expect: 2 -->
```tuff
fn SizedList<copy T, L : USize>(default : T) => {
  let mut array = [default; L];
  let mut count = 0USize;

  fn set(&mut this, index : USize, element : T) : Bool => {
    if (index >= array.length) return false;
    array[index] = element;
    count = if (index >= count) index + 1 else count;
    true
  }

  out fn add(&mut this, element : T) : Bool => set(count, element);
  out fn size() => count;
  this
}

contract List<T> {
  fn add(&mut this, element : T) : Bool;
  fn size() : USize;
}

type SizedList<copy T, L : USize> satisfies List<T>;

fn addMembers<L : List<I32>>(list : &mut L) => {
  list.add(3);
  list.add(4);
}

let mut list = SizedList<I32, 3>(0);
addMembers<SizedList<I32, 3>>(&mut list);
list.size()
```

Each contract method must be an `out fn` with the same parameter and return types. A method that changes the object needs `&mut this` in the contract. `satisfies` goes in the same function body as the function it names (or at the top level, for a top-level one), and writes that function's type parameters with the same bounds.

#### Contract objects

A bound picks the method when the program is checked. A **contract object** picks it while the program runs, so one variable or parameter can hold any type that satisfies the contract. `List<I32>(&mut x)` makes an object that borrows `x`:

<!-- expect: 5 -->
```tuff
fn Box() => {
  let mut held = 0I32;
  out fn get() => held;
  out fn put(&mut this, value : I32) : Bool => { held = value; true }
  this
}

contract Cell {
  fn get() : I32;
  fn put(&mut this, value : I32) : Bool;
}

type Box satisfies Cell;

fn fill(cell : &mut Cell) => { cell.put(5); }

let mut box = Box();
let mut cell = Cell(&mut box);
fill(&mut cell);
cell.get()
```

- `Cell(&x)` makes a read-only object, which calls only the methods that do not take `&mut this`.
- As a written type, `Cell` is a read-only object and `mut Cell` a writable one, as in `fn view(box : &mut Box) : mut Cell => Cell(box);`. `&mut Cell` is a reference to a writable object.
- An object only borrows. It owns and drops nothing, follows the rules of references, and cannot be read with `*`.
- A method without `&mut this` sees a `&mut` reference stored in its struct as `&`.

### Receiver shorthands

In the receiver of an `out fn`, the name of the enclosing function may be left out:

| Shorthand | Means |
| --- | --- |
| `&this` | `&Wrapper.this` |
| `&mut this` | `&mut Wrapper.this` |
| `this` | `Wrapper.this` |

The shorthand is only for the parameter list. In the body the receiver is still `Wrapper.this`. A bare `this` there is not the receiver: it is the scope of the method itself (its fields and parameters), so `this is Wrapper` is `false` even when the parameter was written `this`. `Wrapper.this is Wrapper` is `true`. With an `&this` receiver, `Wrapper.this` is a reference, so it `is &Wrapper`.

The type after `is` may be written as a receiver is, and the answer follows the declared receiver:

| Receiver | `is Wrapper.this` | `is &Wrapper.this` | `is &mut Wrapper.this` |
| --- | --- | --- | --- |
| `this` | `true` | `false` | `false` |
| `&this` | `false` | `true` | `false` |
| `&mut this` | `false` | `true` | `true` |

<!-- expect: 10 -->
```tuff
fn Wrapper() => {
  out fn receiver(this) => Wrapper.this is Wrapper;
  out fn scope(this) => this is Wrapper;
  this
}
let a = Wrapper();
let b = Wrapper();
let x = if (a.receiver()) 10 else 0;
let y = if (b.scope()) 1 else 0;
x + y
```

### Receiver functions

You can also add a method to any struct from outside. The first parameter, the **receiver**, is written `Name.this`. A receiver may also be a value of another type, such as an alias or an array type, including an alias of a union such as `Option<T>`:

<!-- expect: 3 -->
```tuff
struct Point { mut x : I32 }
fn bump(&mut Point.this) : Void => {
  Point.this.x = Point.this.x + 1I32;
};
let mut p = Point { x : 2I32 };
p.bump();
p.x
```

| Receiver | Meaning |
| --- | --- |
| `&Point.this` | borrows the value; cannot write it |
| `&mut Point.this` | borrows it and may write its fields; the variable must be `mut` |
| `Point.this` | moves the value into the method |

More about receivers:

- `Point.this.x` reads a field. You cannot assign the receiver itself, but you can copy it into a `mut` variable.
- A receiver function may declare a return type. Without one, its body cannot be a reference.
- The body sees the names visible where the function is declared.
- You cannot call one through a variable that holds a reference, such as `r.bump()` with `let r = &p;`.
- A receiver function cannot share a name with a method of its struct.
- You cannot write through a shared reference, even through a copy of it.
- `&Point.this` and `&mut Point.this` can be passed to calls. To keep the receiver, write `let q = Point.this;`.
- A receiver of any type is written with that type, such as `&[I32; 3].this` or `&Alias.this` for `type Alias = [I32; 3];`. Inside the body, the same type is written before `.this`, as in `for (element in [I32; 3].this)`.

A method on an array sums its elements. A plain number takes the sized type of the sized values assigned to it, and keeps that type for its whole life. Here `sum` takes `I32` from `element`:

<!-- expect: 6 -->
```tuff
type Alias = [I32; 3];
fn computeSum(&Alias.this) => {
  let mut sum = 0;
  for (element in Alias.this) {
    sum += element;
  }
  sum
};
let array = [1, 2, 3];
array.computeSum()
```

A type parameter can have a bound. `T : Int` takes any sized integer type, and `L : USize` takes a length, which the call gives as a type argument. Here `L` is the length of the receiver, so `array.computeSum<I32, 3>()` passes `I32` for `T` and `3` for `L`:

<!-- expect: 6 -->
```tuff
fn computeSum<T : Int, L : USize>(&[T; L].this) : T => {
  let mut sum = 0;
  for (element in [T; L].this) {
    sum += element;
  }
  sum
};
let array = [1, 2, 3];
array.computeSum<I32, 3>()
```

### Inferred type arguments

A call may leave out its type arguments when the receiver and the arguments give every one. A sized argument decides a type parameter before a plain number does. When a type parameter appears only in the result, write the type arguments.

A closure may write its result type, `(p : I32) : I32 => p + 1`. A generic struct with no fields is written without braces, such as `None<I32>`, both as a value and as a case. When the cases of a `match` give different structs, the `match` gives their union, which a declared type then checks. The branches of an `if` do the same:

<!-- expect: 2 -->
```tuff
struct Some<T> { field : T }
struct None<T> {}
type Option<T> = Some<T> | None<T>;

fn map<T, R>(Option<T>.this, mapper : (T) => R) : Option<R> => {
  match (Option<T>.this) {
    case Some<T> { field } => Some<R> { field : mapper(field) };
    case None<T> => None<R>;
  }
}

fn orElse<T>(Option<T>.this, other : T) : T => {
  match (Option<T>.this) {
    case Some<T> { field } => field;
    case None<T> => other;
  }
}

fn getSomeValue() : Option<I32> => Some<I32> { field : 1 };

getSomeValue()
  .map((param : I32) : I32 => param + 1)
  .orElse(0)
```

A function with a braced body needs no `;` after its closing brace.

### Comparing structs

`a == b` on two structs calls `eq` when the program declares one. Otherwise it compares each field with `==`, and `a != b` is `!(a == b)`:

<!-- expect: 1 -->
```tuff
struct Point { x : I32, y : I32 }
fn eq(&Point.this, other : &Point) =>
  Point.this.x == other.x && Point.this.y == other.y;
let first = Point { x : 3, y : 4 };
let second = Point { x : 3, y : 4 };
first == second
```

- An `eq` must have exactly this form, `(&Point.this, other : &Point)`, and give a `Bool`. A fn named `eq` of any other form is an error, not ignored.
- Without `eq`, every field must be a number, a boolean, or a struct compared the same way. An array or a struct with its own `eq` as a field is an error.
- Both sides must be variable names. Neither is moved.
- Each struct has its own `eq`: an `eq` for one struct does not change how another struct compares.

### Calls on any value

You can call a method on a result, as in `Counter().increment().increment().amount`. Tuff keeps the value in a hidden temporary until that whole chain is finished.

If a struct has no method called `f`, then `p.f()` calls the ordinary function `f(&p)`, provided its first parameter is a reference to that struct. `p` is still yours afterwards.

### Function values

A fn can be stored in a let and called through its name. A function type writes its parameter types and result. `&(A, B) => R` is a function that only reads what it sees, `&mut (A, B) => R` may write names outside it, and `(A, B) => R` is used up by a call or a read. A closure is written as `(x : I32) => body` and borrows the names it uses. A closure that writes one of them is an `&mut` function, and a let may leave the type out to take the type of its value.

A closure passed straight to a parameter of a function type may leave its own types out, since the parameter gives them: `(x) => x + 1`, or `x => x + 1` for one parameter. A call argument may also be written with `_` for each parameter, in order, so `_ + 1` is `x => x + 1` and `_ * _` takes two. With calls inside calls, the innermost argument that holds a `_` becomes the closure, so `f(o.map(_ + 1))` maps inside `f`. An argument that is only `_` passes to the call around it, so `map(twice(_))` is `map(x => twice(x))`. Anywhere else, such as `let f = x => x;`, the type must be written.

A function type with one parameter may leave out its parentheses where a type is declared, `I32 => Void`.

The result of a call can be called, `add(1)(2)`.

A closure that is the result of a fn owns the names it uses, so it may outlive them. Numbers and booleans are copied into it, and other values move into it. It cannot keep a reference to a local, or a value that has a `drop`:

<!-- expect: 5 -->
```tuff
fn keep(x : I32) : () => I32 => () => x;

let kept = keep(5I32);
kept()
```

A function type may give `Void`, as in `() => Void`, and a closure may write it as its result, `() : Void => { hi(); }`. A braced closure body may end in no expression, as a `Void` fn's body may, so `let f : () => Void = () => { hi(); };` gives Void. A closure with a bare body, or a call that is Void, must still give a value. The braces of a closure's body are not a block expression, so a call that takes one can be a statement, `run(() => { hi(); });`.

<!-- expect: 12 -->
```tuff
fn apply(f : (I32, I32) => I32) : I32 => f(2I32, 3I32);

apply((a, b) => a * b) + apply(_ + _) + 1I32
```

<!-- expect: 7 -->
```tuff
fn add(first : I32, second : I32) : I32 => first + second;

let func : &(I32, I32) => I32 = add;
func(3, 4)
```

### Async functions

An **async function** gives a **future**: a function that is handed a callback, which receives the result. Plain code calls the future with that callback:

<!-- expect: 2 -->
```tuff
async fn one() : U8 => 1U8;

async fn next() : U8 => {
  let x : U8 = one().await;
  if (x <= U8::MAX - 1U8) { x + 1U8 } else { x }
}

let mut result : U8 = 0U8;
next()(value => {
  result = value;
});
result
```

`async` and `await` are a shorter way to write closures. `async fn one() : U8` has the type of `fn one() : Future<U8>`, where `Future` is an alias you can write yourself:

<!-- expect: 1 -->
```tuff
type Future<T> = (T => Void) => Void;

fn one() : Future<U8> => (done : U8 => Void) => {
  done(1U8);
};

let mut result : U8 = 0U8;
one()(value => {
  result = value;
});
result
```

`async fn f() : Future<U8>` is something else: a future whose value is a future.

`let x = one().await; rest` means `one()(x => { rest })`. Nothing runs at the same time as anything else: a future runs when it is called, and the callback runs when the future calls it.

- The result type must be written. An async `Void` function has the type `(() => Void) => Void` and has a braced body.
- `await` is a whole statement of the async function's own body, `let x = f().await;` or `f().await;`. It cannot stand inside an expression, an `if`, a loop, or a closure.
- `.await` follows the future it waits for, a call or a name, so no field may be named `await`.
- `f().await;` is for a `Void` result. To ignore a value, bind it to a name.
- A future can be called once. It owns what it uses, such as the parameters of its async function.
- A `return` cannot be used in an async function, and a method cannot be async.

### Methods as values

An `out fn` with no receiver is a method of the struct its fn returns. It may read the parameters of that fn, which are kept as fields of the struct, and its path is a function value whose first argument is the receiver:

<!-- expect: 7 -->
```tuff
fn Point(x : I32, y : I32) => {
  out fn manhattan() => x + y;

  this
}

let rawFunction : (&Point.this) => I32 = Point::manhattan;

let pt = Point(3, 4);
rawFunction(&pt)
```

- A method that changes the struct, such as one declared `Void`, has no value.

### Drop

A struct value that has a fn `drop` taking the struct by value is dropped once, right after the last statement that uses its name. A value moved into another name is dropped by that name instead, and a fn that takes the struct by value drops it when its body ends.

<!-- expect: 100 -->
```tuff
struct Wrapper {
  field : I32
}

let mut amount = 0;
fn drop(Wrapper.this) : Void => {
  amount = Wrapper.this.field;
};

let wrapper = Wrapper { field : 100 };

amount
```

A dropped value drops what it holds: its own `drop` runs first, then its fields, last declared first, or its elements, last first. A struct or array without a `drop` of its own drops what it holds too.

<!-- expect: 921 -->
```tuff
struct Part { id : I32 }
struct Pair { first : Part, second : Part }
let mut n = 0;
fn drop(Part.this) : Void => {
  n = n * 10 + Part.this.id;
};
fn drop(Pair.this) : Void => {
  n = n * 10 + 9;
};
{
  let pair = Pair { first : Part { id : 1 }, second : Part { id : 2 } };
}
n
```

- A field or element that is moved out is dropped by its new owner only.
- A part cannot be moved out of a value that has its own `drop`. Read it in place, or take a reference to it.
- Assigning to a field or element drops the value it held.
- A value that holds something with a `drop` cannot be copied out of a reference.
- A `drop` cannot move its own receiver, such as `let keep = Pair.this;`, though it can read it or take a reference to it.
- A name that only looks at a value, such as a loop element, a name bound by `is`, or one from outside a closure, cannot move a value that has a `drop`.
- `let { a } = pair;` takes the whole of `pair`. `a` is dropped by its new name, and the fields that no name takes are dropped at once. The names of a `match` case work the same way, and end with the case.
- A value that nothing takes is dropped as soon as it is finished with: the result of a call used as a statement, or a temporary such as `open().id` or `for (h in [open()])`.
- A method that takes `this` by value owns it, and drops it unless it hands it on.
- A fn that moves a value declared outside it can run that move once. A second call is an error, as is using such a fn as a value.

### Calling Tuff from TypeScript

At the top level of the entry module of a project, `out fn` exports a fn from the compiled file, and `tuffc` writes a `.d.ts` file beside it. This works only for a module set, as `tuffc` compiles one, not for a single source given to `interpretTuff`.

```text
struct Point { x : I32, y : I32 }
out fn swap(p : Point) : Point => Point { x : p.y, y : p.x };
0
```

```ts
import { swap } from "../out/Main.js";

swap({ x: 1, y: 2 }); // { x: 2, y: 1 }
```

- Only declarations come before an `out fn`, in the entry and in every module it reaches: no `let` and no statement that runs. Its name is declared once. Fns declared beside it may stay private.
- Parameters and the result are numbers, booleans, arrays, and structs of these, with the JS values of [the table below](#the-signature-is-trusted). The result may be `Void`. A generic fn, a generic struct, a struct with a private field, a type with a drop, a struct named as a word TypeScript reserves, and a fn named `then` are refused.
- Importing the file runs no statement of the program and calls no host function. Run directly, the file runs the program once.
- Each argument is checked against its declared type, including its refinement, and copied, so the caller's value never changes. The result is a copy too. A failed check is thrown as an `Error` whose `reason` names it.

## 14. Extern fns

An `extern fn` declares a fn with no body. It names a host function, which is plain JS. `interpretTuff` takes the host functions as its second argument, and a compiled file imports each from its native library and calls it directly:

```text
extern fn add(a : I32, b : I32) : I32;
add(2I32, 3I32)
```

```text
interpretTuff(source, { add: (a, b) => Number(a) + Number(b) }) // gives the value 5
```

- Parameters and the return type are numbers, booleans, extern types, and structs and arrays of these, all passed by value. A parameter may also be `&Str`, which the host receives as a JS string, or `&[&Str]`, which the host receives as a JS array of strings. A parameter or return type may also be a function type, as described below. Any other reference or the struct of a fn is an error, also as a field of a struct, and so is a function type as a field or an element. Text is returned only as `&global Str`, which lives for the whole run: `extern fn name() : &global Str;`. Any other text result is an error.
- `Void` is written only as the return type, such as `extern fn log() : Void;`. What the host returns is ignored.
- A module cannot declare an extern fn. Declare it outside the module.

### Extern types

`extern type Name;` declares a type whose values only a host builds and reads, such as a handle or a promise. It may take type parameters, as in `extern type Promise<T>;`. An extern fn returns a value of the type and takes it back:

```text
extern type Handle;
extern fn open() : Handle;
extern fn read(handle : Handle) : I32;
read(open())
```

A value of an extern type moves like a struct, so passing it to a fn leaves its name empty. It has no fields, no literal, and no drop, and `==` refuses it unless you write `fn eq` for it.

An extern fn may have type parameters, as in `extern fn resolve<T>(value : T) : Promise<T>;`. Each call checks that the types it gives them are ones a host can pass. Inside a generic fn, a type parameter of that fn is passed only as an argument of an extern type, such as `Promise<U>`.

### Types from a native library

A module set may import an exported interface of a native library by its name, and use it as a struct without declaring it again:

```ts
export interface Container<T> {
  value : T;
}
```

```text
let { extern Container } = extern lib;
Container<I32> { value : 100 }.value
```

- A field may be a type parameter, `boolean` (which is `Bool`), another interface of the library, or a function type of these. A function type is `(A) => R`, and `void` is `Void`. Import each interface that a field names, in the same list.
- A field of the type `true` or `false` is a `Bool` that holds that value. A struct literal writes it, as in `Ok<I32> { ok : true, value : 1 }`, and any other value is refused, including a name that holds it.
- `number`, `string`, other literal types such as `1`, optional fields, methods, `extends`, and constrained or defaulted type parameters are refused. TypeScript's `number` does not say which Tuff number it is.
- The fields cannot be assigned, as the fields of any struct that are not `mut`.
- Only the text of the library is read. It is not run for its types, and a compiled file imports no type from it.

### Functions across a host

A parameter or return type may be a function type, in any of its three forms: `(A) => R`, `&(A) => R`, and `&mut (A) => R`. Its parameters and result are types that cross by value, or function types again:

```text
type Future<T> = (T => Void) => Void;
extern fn later(x : I32) : Future<I32>;

let mut got = 0;
later(7)((value) => { got = value; });
got
```

- A Tuff closure reaches the host as a JS function, and a JS function that the host gives is called like any fn.
- A host may call a function it was given at any time, such as when a promise settles. A function of a `&` or `&mut` type is only borrowed, so the host must not keep it past the call. Nothing checks this.
- A closure given to a host borrows the names it uses, as any argument closure does. A host that calls it after the block of such a name has ended still reads the value, but its drop has already run.
- `interpretTuff` compares the two backends only for calls made before the program ends. A later call runs, unchecked.

### The signature is trusted

Nothing is checked, wrapped, or converted between a compiled file and a host function, with one exception for text: a `&Str` parameter, and each text of a `&[&Str]` parameter, is decoded as UTF-8, and a byte that is not UTF-8 becomes U+FFFD, and a `&global Str` result is the UTF-8 bytes of the JS string the host returns. The host is given and must return exactly these JS values:

| Tuff type | JS value |
| --- | --- |
| `Bool` | `boolean` |
| `U8`, `U16`, `U32`, `I8`, `I16`, `I32` | `number` |
| `U64`, `I64`, `USize`, `ISize` | `bigint` |
| an array | an array of the declared length |
| an extern type | whatever the host gave, unchanged |
| a struct | a plain object with exactly its fields, each its own property |
| a `&Str` parameter | a `string`, decoded from its bytes as UTF-8 |
| a `&[&Str]` parameter | an array of `string`, each decoded from its bytes as UTF-8 as a `&Str` is |
| a `&global Str` result | a `string`, converted to its UTF-8 bytes and kept for the whole run |

- A host that returns anything else, such as a number out of range, a missing field, a value that breaks a field's refinement, or a `Promise`, leaves the program with no defined behavior. Nothing reports it.
- A host that throws stops the program with its own error.
- A struct or array belongs to the program once returned, and to the host once passed. A host that keeps one and changes it later changes what the program sees.
- A missing export fails when the compiled file is loaded, as any JS import does.
- `interpretTuff` runs the program twice to compare the backends. It converts its own values to the ones above, and still reports an extern fn that it was given no host for.

## 15. When something goes wrong

Tuff stops at the first problem and tells you four things: what is wrong, where, why, and how to fix it. Common surprises:

- `x == 1` fails when `x` is sized. Write `x == 1U8`.
- `1 < 2 < 3` is a type mismatch. Write `1 < 2 && 2 < 3`.
- `if (true) 2 * 3 else 4` is rejected, because each branch is a single operand. Write `if (true) { 2 * 3 } else 4`.
- A mistake in a branch that never runs, such as an unknown name, may go unreported.
