# Product Requirements Document — SauceDemo (Swag Labs)

## 1. Overview
SauceDemo is a demo e-commerce web application used for automated testing practice. It simulates a product catalog with user authentication, product sorting, cart management, and checkout.

## 2. Personas
- **Guest / Customer**: browses products, adds to cart, checks out (standard_user).
- **Locked-out user**: credentials exist but login is blocked (locked_out_user).

## 3. Functional Requirements

### 3.1 Login
- Users log in with username + password.
- Valid users (standard_user, problem_user, performance_glitch_user, visual_user) reach the product catalog.
- Invalid credentials show error: "Epic sadface: Username and password do not match...".
- locked_out_user shows: "Epic sadface: Sorry, this user has been locked out."

### 3.2 Product Catalog
- 6 products displayed as cards with name, description, price, and Add to Cart button.
- Sorting dropdown supports: Name (A to Z), Name (Z to A), Price (low to high), Price (high to low).
- Sorting reorders products correctly.

### 3.3 Cart
- Add to Cart changes button to "Remove" and increments cart badge count.
- Cart page lists added items with name, description, price, quantity.
- Remove deletes item and decrements badge.
- Empty cart shows "Your cart is empty".

### 3.4 Checkout
- Checkout requires: first name, last name, ZIP code.
- Empty fields block progression with validation errors.
- Order summary shows items, tax (8%), total.
- Finish shows "Thank you for your order!" confirmation.
- Cancel returns to cart/catalog without ordering.

## 4. Non-Functional
- Responsive UI; standard browser support.
- No backend persistence — session-only state.
