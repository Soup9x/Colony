# Changelog

## 1.4.0

- The Greeting widget's Name field suggests people Hello has greeted (a settings lookup,
  `lookups`).

## 1.3.0

- A "Hello" section on device pages (`deviceSections`): greets the device and says whether
  it has an agent.

## 1.2.0

- Search results greet the name again when chosen (`params` on search results).

## 1.1.0

- Integrations: the Greeting widget can be bound to a Hello endpoint and shows its name;
  endpoints take an optional token (a secret field, sent as a Bearer token when testing).
- `"integration"` in `permissions.network`: the module may reach its endpoints' hosts.

## 1.0.0

- First version: the reference module for colonyApi 1.
